import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { API_BASE_URL, socket } from "../socket";
import type {
  IceServerConfig,
  MeetingParticipantInfo,
  WorkspaceMeeting,
} from "../types/board";
import { getAvatarColor, getInitials } from "../utils/avatar";

interface MeetingModalProps {
  isOpen: boolean;
  workspaceId: string;
  boardId: string;
  currentUserId: string;
  currentUserEmail: string;
  currentUserName?: string;
  initialInviteCode?: string | null;
  onClose: () => void;
  onConsumeInitialInvite?: () => void;
}

type MeetingConnectionState =
  | "idle"
  | "joining"
  | "connected"
  | "reconnecting"
  | "permission_error";

type LayoutMode = "gallery" | "spotlight";

const MEETING_REACTIONS = ["👍", "❤️", "😂", "🔥", "👏", "🚀", "🎉", "😮"] as const;

interface FloatingMeetingReaction {
  id: string;
  senderName: string;
  emoji: string;
  socketId: string;
  leftOffsetPct: number;
}

function waitForSocketReady(timeoutMs = 6000): Promise<boolean> {
  if (socket.connected && socket.id) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      socket.off("connect", onConnect);
      resolve(Boolean(socket.connected && socket.id));
    }, timeoutMs);

    function onConnect() {
      window.clearTimeout(timer);
      resolve(true);
    }

    socket.once("connect", onConnect);
    if (!socket.connected) {
      socket.connect();
    }
  });
}

function VideoTile({
  stream,
  muted,
  name,
  email,
  avatarColor,
  isAudioOn,
  isVideoOn,
  isScreenSharing,
  isLocal,
  compact,
  activeReaction,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  name: string;
  email: string;
  avatarColor?: string;
  isAudioOn: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  isLocal?: boolean;
  compact?: boolean;
  activeReaction?: string | null;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const hasLiveVideoTrack = Boolean(
    stream && stream.getVideoTracks().some((t) => t.readyState !== "ended")
  );
  const showVideo = Boolean(hasLiveVideoTrack && (isVideoOn || isScreenSharing));

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream && showVideo) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [stream, showVideo]);

  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl || muted) return;
    if (stream && !showVideo) {
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      void audioEl.play().catch(() => {});
    } else {
      audioEl.srcObject = null;
    }
  }, [stream, showVideo, muted]);

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-2xl border bg-slate-900 shadow-lg transition ${
        isLocal
          ? "border-indigo-500/40"
          : "border-slate-700/90 hover:border-slate-500"
      } ${compact ? "aspect-video w-48 shrink-0" : "aspect-video w-full h-full max-h-[62vh]"}`}
    >
      {showVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted}
          className={`h-full w-full ${
            isScreenSharing ? "object-contain bg-black" : "object-cover"
          } ${isLocal && !isScreenSharing ? "scale-x-[-1]" : ""}`}
        />
      ) : (
        <div className="flex flex-col items-center gap-2.5 p-4 text-center">
          <div
            style={{ backgroundColor: getAvatarColor(avatarColor, email) }}
            className={`flex items-center justify-center rounded-full font-bold text-white shadow-md ${
              compact ? "h-11 w-11 text-sm" : "h-20 w-20 text-xl"
            }`}
          >
            {getInitials(name, email)}
          </div>
          {!compact && (
            <span className="text-xs font-medium text-slate-300">
              {stream ? "Camera is off" : "Connecting video stream..."}
            </span>
          )}
        </div>
      )}

      {/* Hidden audio output for remote peers when camera is turned off */}
      {!muted && stream && !showVideo && (
        <audio ref={audioRef} autoPlay className="hidden" />
      )}

      {activeReaction && (
        <div className="pointer-events-none absolute top-3 left-3 z-20 flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xl shadow-lg ring-1 ring-white/20 animate-bounce">
          <span>{activeReaction}</span>
        </div>
      )}

      {/* Zoom-style bottom participant pill */}
      <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center justify-between gap-2 rounded-xl bg-black/65 px-3 py-1.5 text-xs text-white backdrop-blur-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isAudioOn ? "bg-emerald-400" : "bg-rose-500"
            }`}
          />
          <span className="truncate font-semibold">
            {name} {isLocal ? "(You)" : ""}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
          {isScreenSharing && (
            <span className="rounded bg-indigo-500/90 px-1.5 py-0.5 text-[10px] font-semibold">
              Sharing Screen
            </span>
          )}
          <span title={isAudioOn ? "Mic On" : "Muted"}>
            {isAudioOn ? "🎙️" : "🔇"}
          </span>
        </div>
      </div>
    </div>
  );
}

export function MeetingModal({
  isOpen,
  workspaceId,
  boardId,
  currentUserId,
  currentUserEmail,
  currentUserName,
  initialInviteCode,
  onClose,
  onConsumeInitialInvite,
}: MeetingModalProps) {
  const [activeMeetings, setActiveMeetings] = useState<WorkspaceMeeting[]>([]);
  const [currentMeeting, setCurrentMeeting] = useState<WorkspaceMeeting | null>(null);
  const [isHostSession, setIsHostSession] = useState(false);
  const [confirmEndAll, setConfirmEndAll] = useState(false);
  const [participants, setParticipants] = useState<MeetingParticipantInfo[]>([]);
  const [selfSocketId, setSelfSocketId] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("gallery");
  const [connState, setConnState] = useState<MeetingConnectionState>("idle");
  const [newMeetingTitle, setNewMeetingTitle] = useState("");
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [isAudioOn, setIsAudioOn] = useState(true);
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [reactionBarOpen, setReactionBarOpen] = useState(false);
  const [floatingReactions, setFloatingReactions] = useState<FloatingMeetingReaction[]>([]);
  const [tileReactions, setTileReactions] = useState<Record<string, string>>({});

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});

  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const peerConnsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const iceServersRef = useRef<IceServerConfig[]>([
    { urls: "stun:stun.l.google.com:19302" },
  ]);
  const activeMeetingIdRef = useRef<string | null>(null);
  const selfSocketIdRef = useRef<string | null>(null);

  const loadWorkspaceMeetings = useCallback(async () => {
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/meetings`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resp.ok) {
        const data = await resp.json();
        setActiveMeetings(data.meetings ?? []);
      }
    } catch {
      // ignore transient network errors
    }
  }, [workspaceId]);

  useEffect(() => {
    if (isOpen) {
      void loadWorkspaceMeetings();
    }
  }, [isOpen, loadWorkspaceMeetings]);

  const closeAllPeersAndMedia = useCallback(() => {
    for (const pc of peerConnsRef.current.values()) {
      pc.close();
    }
    peerConnsRef.current.clear();
    pendingIceRef.current.clear();
    setRemoteStreams({});

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    cameraTrackRef.current = null;
    selfSocketIdRef.current = null;
    setSelfSocketId(null);
    setLocalStream(null);
    setIsScreenSharing(false);
  }, []);

  const acquireLocalMedia = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatusNotice(
        "Browser camera/microphone API unavailable — joined in listen-only mode."
      );
      setIsAudioOn(false);
      setIsVideoOn(false);
      return { stream: null as MediaStream | null, audio: false, video: false };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      localStreamRef.current = stream;
      cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
      setLocalStream(stream);
      setIsAudioOn(stream.getAudioTracks().some((t) => t.enabled));
      setIsVideoOn(stream.getVideoTracks().some((t) => t.enabled));
      return { stream, audio: true, video: true };
    } catch {
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        localStreamRef.current = audioStream;
        setLocalStream(audioStream);
        setIsAudioOn(true);
        setIsVideoOn(false);
        setStatusNotice("Camera unavailable or blocked — connected with audio only.");
        return { stream: audioStream, audio: true, video: false };
      } catch (err) {
        setConnState("permission_error");
        setErrorMsg(
          err instanceof Error
            ? `Microphone/Camera access issue (${err.message}). Connected in listen-only mode so you can still view others.`
            : "Microphone/Camera permission denied. Connected in listen-only mode so you can still view others."
        );
        setIsAudioOn(false);
        setIsVideoOn(false);
        return { stream: null as MediaStream | null, audio: false, video: false };
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    (remoteSocketId: string, remoteUserId: string, meetingId: string): RTCPeerConnection => {
      const peerKey = remoteSocketId || remoteUserId;
      const existing = peerConnsRef.current.get(peerKey);
      if (existing) {
        existing.close();
        peerConnsRef.current.delete(peerKey);
      }

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      } else {
        // Listen-only peer still declares recvonly transceivers so remote video/audio flow seamlessly!
        pc.addTransceiver("video", { direction: "recvonly" });
        pc.addTransceiver("audio", { direction: "recvonly" });
      }

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          socket.emit("meeting_signal_ice", {
            meetingId,
            targetSocketId: remoteSocketId,
            targetUserId: remoteUserId,
            candidate: evt.candidate.toJSON(),
          });
        }
      };

      const attachTrack = (track: MediaStreamTrack, incomingStream?: MediaStream) => {
        setRemoteStreams((prev) => {
          const baseTracks = incomingStream
            ? incomingStream.getTracks()
            : prev[peerKey]
              ? [...prev[peerKey].getTracks()]
              : [];
          const deduped = new Map<string, MediaStreamTrack>();
          for (const t of baseTracks) deduped.set(t.id, t);
          deduped.set(track.id, track);
          return {
            ...prev,
            [peerKey]: new MediaStream(Array.from(deduped.values())),
          };
        });
      };

      pc.ontrack = (evt) => {
        const [incomingStream] = evt.streams;
        attachTrack(evt.track, incomingStream);
        evt.track.onunmute = () => {
          attachTrack(evt.track, incomingStream);
        };
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setConnState("connected");
        } else if (pc.connectionState === "disconnected") {
          setConnState("reconnecting");
        }
      };

      peerConnsRef.current.set(peerKey, pc);
      return pc;
    },
    []
  );

  const flushQueuedIce = async (peerKey: string, pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current.get(peerKey);
    if (!queued || queued.length === 0) return;
    pendingIceRef.current.delete(peerKey);
    for (const candidate of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    }
  };

  const enterMeetingRoom = useCallback(
    async (meeting: WorkspaceMeeting, servers: IceServerConfig[]) => {
      setErrorMsg(null);
      setStatusNotice(null);
      setConnState("joining");
      iceServersRef.current =
        servers.length > 0 ? servers : [{ urls: "stun:stun.l.google.com:19302" }];

      const socketReady = await waitForSocketReady();
      if (!socketReady) {
        setConnState("idle");
        setErrorMsg("WebSocket connection not ready yet. Please try joining again.");
        return;
      }

      const media = await acquireLocalMedia();
      activeMeetingIdRef.current = meeting.id;
      setCurrentMeeting(meeting);

      const joinRes = await new Promise<{
        ok?: boolean;
        error?: string;
        selfSocketId?: string;
        participants?: MeetingParticipantInfo[];
        iceServers?: IceServerConfig[];
      }>((resolve) => {
        socket.emit(
          "meeting_join",
          {
            meetingId: meeting.id,
            isAudioOn: media.audio,
            isVideoOn: media.video,
          },
          resolve
        );
      });

      if (!joinRes?.ok) {
        closeAllPeersAndMedia();
        activeMeetingIdRef.current = null;
        setCurrentMeeting(null);
        setConnState("idle");
        setErrorMsg(joinRes?.error ?? "Unable to join meeting signaling room.");
        return;
      }

      const mySid = joinRes.selfSocketId ?? socket.id ?? null;
      selfSocketIdRef.current = mySid;
      setSelfSocketId(mySid);

      if (joinRes.iceServers?.length) {
        iceServersRef.current = joinRes.iceServers;
      }

      const list = joinRes.participants ?? [];
      setParticipants(list);
      setConnState("connected");

      // Initiate WebRTC offer to all existing peer connections (keyed by socketId so even same-user tabs connect cleanly)
      for (const peer of list) {
        const peerSid = peer.socketId ?? "";
        if (peerSid && mySid && peerSid === mySid) continue;
        if (!peerSid && peer.userId === currentUserId) continue;

        const pc = createPeerConnection(peerSid, peer.userId, meeting.id);
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        socket.emit("meeting_signal_offer", {
          meetingId: meeting.id,
          targetSocketId: peerSid || undefined,
          targetUserId: peer.userId,
          offer: pc.localDescription,
        });
      }
    },
    [acquireLocalMedia, closeAllPeersAndMedia, createPeerConnection, currentUserId]
  );

  const handleJoinByCode = useCallback(
    async (rawInput: string) => {
      const match = rawInput.match(/[?&]meeting=([^&]+)/);
      const trimmed = (match ? decodeURIComponent(match[1]) : rawInput).trim();
      if (!trimmed) return;
      setErrorMsg(null);
      const token = localStorage.getItem("auth_token") ?? "";
      try {
        const resp = await fetch(
          `${API_BASE_URL}/api/meetings/join/${encodeURIComponent(trimmed)}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        const data = await resp.json();
        if (!resp.ok) {
          setErrorMsg(data.error ?? "Failed to join meeting.");
          return;
        }
        setIsHostSession(false);
        setConfirmEndAll(false);
        await enterMeetingRoom(data.meeting, data.iceServers ?? []);
      } catch {
        setErrorMsg("Network error joining meeting.");
      }
    },
    [enterMeetingRoom]
  );

  useEffect(() => {
    if (isOpen && initialInviteCode && !currentMeeting) {
      const code = initialInviteCode;
      onConsumeInitialInvite?.();
      void handleJoinByCode(code);
    }
  }, [isOpen, initialInviteCode, currentMeeting, onConsumeInitialInvite, handleJoinByCode]);

  const handleLeaveMeeting = useCallback(() => {
    const meetingId = activeMeetingIdRef.current;
    if (meetingId && socket.connected) {
      socket.emit("meeting_leave", { meetingId });
    }
    closeAllPeersAndMedia();
    activeMeetingIdRef.current = null;
    setCurrentMeeting(null);
    setIsHostSession(false);
    setConfirmEndAll(false);
    setReactionBarOpen(false);
    setFloatingReactions([]);
    setTileReactions({});
    setParticipants([]);
    setConnState("idle");
    void loadWorkspaceMeetings();
  }, [closeAllPeersAndMedia, loadWorkspaceMeetings]);

  useEffect(() => {
    const handleParticipantJoined = (payload: {
      meetingId: string;
      participants: MeetingParticipantInfo[];
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      setParticipants(payload.participants);
    };

    const handleParticipantLeft = (payload: {
      meetingId: string;
      userId: string;
      socketId?: string;
      participants: MeetingParticipantInfo[];
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      setParticipants(payload.participants);
      const leftKey = payload.socketId || payload.userId;
      const pc = peerConnsRef.current.get(leftKey);
      if (pc) {
        pc.close();
        peerConnsRef.current.delete(leftKey);
      }
      pendingIceRef.current.delete(leftKey);
      setRemoteStreams((prev) => {
        const next = { ...prev };
        delete next[leftKey];
        return next;
      });
    };

    const handleMediaStateUpdated = (payload: {
      meetingId: string;
      userId: string;
      socketId?: string;
      isAudioOn: boolean;
      isVideoOn: boolean;
      isScreenSharing: boolean;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      setParticipants((prev) =>
        prev.map((p) => {
          const matches = payload.socketId
            ? p.socketId === payload.socketId
            : p.userId === payload.userId;
          return matches
            ? {
                ...p,
                isAudioOn: payload.isAudioOn,
                isVideoOn: payload.isVideoOn,
                isScreenSharing: payload.isScreenSharing,
              }
            : p;
        })
      );
    };

    const handleOffer = async (payload: {
      meetingId: string;
      fromUserId: string;
      fromSocketId?: string;
      fromName?: string;
      fromAvatarColor?: string;
      offer: RTCSessionDescriptionInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const peerSid = payload.fromSocketId ?? "";
      const peerKey = peerSid || payload.fromUserId;

      setParticipants((prev) => {
        if (prev.some((p) => (p.socketId || p.userId) === peerKey)) return prev;
        return [
          ...prev,
          {
            userId: payload.fromUserId,
            email: payload.fromName || "Teammate",
            name: payload.fromName || "Teammate",
            avatarColor: payload.fromAvatarColor || "#4f46e5",
            socketId: peerSid || null,
            isAudioOn: true,
            isVideoOn: true,
            isScreenSharing: false,
          },
        ];
      });

      const pc = createPeerConnection(peerSid, payload.fromUserId, payload.meetingId);
      await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));
      await flushQueuedIce(peerKey, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("meeting_signal_answer", {
        meetingId: payload.meetingId,
        targetSocketId: peerSid || undefined,
        targetUserId: payload.fromUserId,
        answer: pc.localDescription,
      });
    };

    const handleAnswer = async (payload: {
      meetingId: string;
      fromUserId: string;
      fromSocketId?: string;
      answer: RTCSessionDescriptionInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const peerKey = payload.fromSocketId || payload.fromUserId;
      const pc = peerConnsRef.current.get(peerKey);
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
      await flushQueuedIce(peerKey, pc);
    };

    const handleIce = async (payload: {
      meetingId: string;
      fromUserId: string;
      fromSocketId?: string;
      candidate: RTCIceCandidateInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const peerKey = payload.fromSocketId || payload.fromUserId;
      const pc = peerConnsRef.current.get(peerKey);
      if (!pc || !pc.remoteDescription) {
        const list = pendingIceRef.current.get(peerKey) ?? [];
        list.push(payload.candidate);
        pendingIceRef.current.set(peerKey, list);
        return;
      }
      await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
    };

    const handleMeetingListChange = () => {
      void loadWorkspaceMeetings();
    };

    const handleMeetingEnded = (payload: { meetingId: string }) => {
      if (payload.meetingId === activeMeetingIdRef.current) {
        setStatusNotice("Meeting was ended by the host.");
        closeAllPeersAndMedia();
        activeMeetingIdRef.current = null;
        setCurrentMeeting(null);
        setIsHostSession(false);
        setConfirmEndAll(false);
        setReactionBarOpen(false);
        setFloatingReactions([]);
        setTileReactions({});
        setParticipants([]);
        setConnState("idle");
      }
      void loadWorkspaceMeetings();
    };

    const handleMeetingReaction = (payload: {
      id: string;
      meetingId: string;
      userId: string;
      socketId: string;
      senderName: string;
      emoji: string;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const peerKey = payload.socketId || payload.userId;
      const bubble: FloatingMeetingReaction = {
        id: payload.id,
        senderName: payload.senderName,
        emoji: payload.emoji,
        socketId: peerKey,
        leftOffsetPct: 12 + Math.floor(Math.random() * 68),
      };

      setFloatingReactions((prev) => [...prev.slice(-14), bubble]);
      setTileReactions((prev) => ({ ...prev, [peerKey]: payload.emoji }));

      window.setTimeout(() => {
        setFloatingReactions((prev) => prev.filter((item) => item.id !== payload.id));
      }, 2800);

      window.setTimeout(() => {
        setTileReactions((prev) => {
          if (prev[peerKey] !== payload.emoji) return prev;
          const next = { ...prev };
          delete next[peerKey];
          return next;
        });
      }, 3000);
    };

    socket.on("meeting_participant_joined", handleParticipantJoined);
    socket.on("meeting_participant_left", handleParticipantLeft);
    socket.on("meeting_media_state_updated", handleMediaStateUpdated);
    socket.on("meeting_signal_offer", handleOffer);
    socket.on("meeting_signal_answer", handleAnswer);
    socket.on("meeting_signal_ice", handleIce);
    socket.on("meeting_created", handleMeetingListChange);
    socket.on("meeting_updated", handleMeetingListChange);
    socket.on("meeting_ended", handleMeetingEnded);
    socket.on("meeting_reaction_received", handleMeetingReaction);

    return () => {
      socket.off("meeting_participant_joined", handleParticipantJoined);
      socket.off("meeting_participant_left", handleParticipantLeft);
      socket.off("meeting_media_state_updated", handleMediaStateUpdated);
      socket.off("meeting_signal_offer", handleOffer);
      socket.off("meeting_signal_answer", handleAnswer);
      socket.off("meeting_signal_ice", handleIce);
      socket.off("meeting_created", handleMeetingListChange);
      socket.off("meeting_updated", handleMeetingListChange);
      socket.off("meeting_ended", handleMeetingEnded);
      socket.off("meeting_reaction_received", handleMeetingReaction);
    };
  }, [createPeerConnection, closeAllPeersAndMedia, loadWorkspaceMeetings]);

  useEffect(() => {
    return () => {
      if (activeMeetingIdRef.current && socket.connected) {
        socket.emit("meeting_leave", { meetingId: activeMeetingIdRef.current });
      }
      closeAllPeersAndMedia();
    };
  }, [closeAllPeersAndMedia]);

  const handleStartInstantMeeting = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/meetings`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            title: newMeetingTitle.trim() || undefined,
            boardId,
          }),
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Failed to start meeting.");
        return;
      }
      setNewMeetingTitle("");
      setIsHostSession(true);
      setConfirmEndAll(false);
      await enterMeetingRoom(data.meeting, data.iceServers ?? []);
    } catch {
      setErrorMsg("Network error starting meeting.");
    }
  };

  const toggleMic = () => {
    const stream = localStreamRef.current;
    const nextAudio = !isAudioOn;
    if (stream) {
      stream.getAudioTracks().forEach((t) => {
        t.enabled = nextAudio;
      });
    }
    setIsAudioOn(nextAudio);
    if (activeMeetingIdRef.current) {
      socket.emit("meeting_media_state", {
        meetingId: activeMeetingIdRef.current,
        isAudioOn: nextAudio,
      });
    }
  };

  const toggleCamera = () => {
    const stream = localStreamRef.current;
    const nextVideo = !isVideoOn;
    if (stream && !isScreenSharing) {
      stream.getVideoTracks().forEach((t) => {
        t.enabled = nextVideo;
      });
    }
    setIsVideoOn(nextVideo);
    if (activeMeetingIdRef.current) {
      socket.emit("meeting_media_state", {
        meetingId: activeMeetingIdRef.current,
        isVideoOn: nextVideo,
      });
    }
  };

  const stopScreenShare = async () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }

    const camTrack = cameraTrackRef.current;
    for (const pc of peerConnsRef.current.values()) {
      const videoSender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (videoSender && camTrack) {
        await videoSender.replaceTrack(camTrack).catch(() => {});
      }
    }
    if (localStreamRef.current && camTrack) {
      const restored = new MediaStream([
        ...localStreamRef.current.getAudioTracks(),
        camTrack,
      ]);
      localStreamRef.current = restored;
      setLocalStream(restored);
    } else if (localStreamRef.current) {
      const audioOnly = new MediaStream(localStreamRef.current.getAudioTracks());
      localStreamRef.current = audioOnly;
      setLocalStream(audioOnly);
    }

    setIsScreenSharing(false);
    if (activeMeetingIdRef.current) {
      socket.emit("meeting_media_state", {
        meetingId: activeMeetingIdRef.current,
        isScreenSharing: false,
      });
    }
  };

  const toggleScreenShare = async () => {
    if (isScreenSharing) {
      await stopScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setErrorMsg("Screen sharing is not supported in this browser.");
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
      });
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;

      screenStreamRef.current = displayStream;
      screenTrack.onended = () => {
        void stopScreenShare();
      };

      for (const pc of peerConnsRef.current.values()) {
        const videoSender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (videoSender) {
          await videoSender.replaceTrack(screenTrack);
        } else {
          pc.addTrack(screenTrack, displayStream);
        }
      }

      const previewStream = new MediaStream([
        ...(localStreamRef.current?.getAudioTracks() ?? []),
        screenTrack,
      ]);
      setLocalStream(previewStream);
      setIsScreenSharing(true);

      if (activeMeetingIdRef.current) {
        socket.emit("meeting_media_state", {
          meetingId: activeMeetingIdRef.current,
          isScreenSharing: true,
        });
      }
    } catch {
      setErrorMsg("Screen sharing cancelled or blocked.");
    }
  };

  const handleEndForAll = async () => {
    if (!currentMeeting) return;
    const token = localStorage.getItem("auth_token") ?? "";
    await fetch(`${API_BASE_URL}/api/meetings/${currentMeeting.id}/end`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
    handleLeaveMeeting();
  };

  const copyInviteLink = async () => {
    if (!currentMeeting) return;
    const link = `${window.location.origin}/?meeting=${currentMeeting.inviteCode}`;
    await navigator.clipboard.writeText(link).catch(() => {});
    setCopiedInvite(true);
    window.setTimeout(() => setCopiedInvite(false), 2500);
  };

  const handleSendMeetingReaction = (emoji: string) => {
    const meetingId = activeMeetingIdRef.current;
    if (!meetingId || !socket.connected) return;
    setReactionBarOpen(false);
    socket.emit("meeting_reaction", { meetingId, emoji }, (res?: { ok?: boolean; error?: string }) => {
      if (res && !res.ok && res.error) {
        setErrorMsg(res.error);
      }
    });
  };

  if (!isOpen) {
    if (!currentMeeting) return null;
    return (
      <div className="hidden" aria-hidden="true">
        {Object.entries(remoteStreams).map(([peerKey, stream]) => (
          <audio
            key={peerKey}
            autoPlay
            ref={(el) => {
              if (el && el.srcObject !== stream) {
                el.srcObject = stream;
                void el.play().catch(() => {});
              }
            }}
          />
        ))}
      </div>
    );
  }

  const mySid = selfSocketId ?? socket.id ?? null;
  const remoteParticipants = participants.filter((p) => {
    if (p.socketId && mySid) return p.socketId !== mySid;
    return p.userId !== currentUserId;
  });
  const totalCount = Math.max(participants.length, remoteParticipants.length + 1);

  const gridColsClass =
    totalCount <= 1
      ? "mx-auto max-w-2xl grid-cols-1"
      : totalCount === 2
        ? "grid-cols-1 md:grid-cols-2"
        : totalCount <= 4
          ? "grid-cols-1 sm:grid-cols-2"
          : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";

  const leadRemote = remoteParticipants[0] ?? null;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !currentMeeting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-2 backdrop-blur-xs sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-5 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 text-lg">
              📹
            </span>
            <div>
              <h2 className="text-sm font-bold text-white">
                {currentMeeting ? currentMeeting.title : "Voice & Video Meetings"}
              </h2>
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    connState === "connected"
                      ? "bg-emerald-400"
                      : connState === "permission_error"
                        ? "bg-amber-400"
                        : connState === "joining" || connState === "reconnecting"
                          ? "bg-sky-400 animate-pulse"
                          : "bg-slate-500"
                  }`}
                />
                <span>
                  {connState === "idle"
                    ? "Zoom-style WebRTC Peer-to-Peer Audio & Video"
                    : connState === "joining"
                      ? "Connecting to WebRTC peers..."
                      : connState === "permission_error"
                        ? `Listen-Only Mode · ${totalCount} ${
                            totalCount === 1 ? "participant" : "participants"
                          }`
                        : connState === "reconnecting"
                          ? "Reconnecting..."
                          : `Connected · ${totalCount} ${
                              totalCount === 1 ? "participant" : "participants"
                            }`}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {currentMeeting && remoteParticipants.length > 0 && (
              <div className="flex items-center rounded-lg border border-slate-700 bg-slate-800 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLayoutMode("gallery")}
                  className={`rounded-md px-2.5 py-1 font-semibold transition ${
                    layoutMode === "gallery"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  ⊞ Gallery
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode("spotlight")}
                  className={`rounded-md px-2.5 py-1 font-semibold transition ${
                    layoutMode === "spotlight"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  ⊡ Speaker
                </button>
              </div>
            )}

            {currentMeeting && (
              <button
                type="button"
                onClick={() => void copyInviteLink()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                {copiedInvite
                  ? "✓ Invite Link Copied!"
                  : `🔗 Copy Invite (${currentMeeting.inviteCode})`}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700"
            >
              {currentMeeting ? "Minimize" : "✕ Close"}
            </button>
          </div>
        </header>

        {errorMsg && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-500/40 bg-rose-950/60 px-4 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
        {statusNotice && (
          <div className="mx-5 mt-3 rounded-lg border border-amber-500/40 bg-amber-950/60 px-4 py-2 text-xs text-amber-200">
            {statusNotice}
          </div>
        )}

        {/* Main Content */}
        {currentMeeting ? (
          <div className="relative flex flex-1 flex-col overflow-hidden">
            {/* Floating Zoom-Style Meeting Reactions Overlay */}
            {floatingReactions.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-24 z-30 h-44 overflow-hidden">
                {floatingReactions.map((rx) => (
                  <div
                    key={rx.id}
                    style={{ left: `${rx.leftOffsetPct}%` }}
                    className="animate-meeting-float absolute bottom-0 flex items-center gap-1.5 rounded-full bg-slate-900/85 px-3 py-1.5 text-sm shadow-xl ring-1 ring-white/20 backdrop-blur-xs"
                  >
                    <span className="text-xl leading-none">{rx.emoji}</span>
                    <span className="text-[11px] font-semibold text-white">
                      {rx.senderName}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Video Stage */}
            <div className="kanban-scroll flex-1 overflow-y-auto p-4 sm:p-5">
              {layoutMode === "spotlight" && leadRemote ? (
                <div className="flex flex-col gap-3">
                  <div className="mx-auto w-full max-w-4xl">
                    <VideoTile
                      key={leadRemote.socketId || leadRemote.userId}
                      stream={
                        remoteStreams[leadRemote.socketId || leadRemote.userId] ??
                        null
                      }
                      name={leadRemote.name}
                      email={leadRemote.email}
                      avatarColor={leadRemote.avatarColor}
                      isAudioOn={leadRemote.isAudioOn}
                      isVideoOn={leadRemote.isVideoOn}
                      isScreenSharing={leadRemote.isScreenSharing}
                      activeReaction={
                        tileReactions[leadRemote.socketId || leadRemote.userId] ?? null
                      }
                    />
                  </div>
                  <div className="kanban-scroll flex items-center gap-3 overflow-x-auto pb-1">
                    <VideoTile
                      stream={localStream}
                      muted
                      name={currentUserName || currentUserEmail}
                      email={currentUserEmail}
                      isAudioOn={isAudioOn}
                      isVideoOn={isVideoOn}
                      isScreenSharing={isScreenSharing}
                      isLocal
                      compact
                      activeReaction={mySid ? tileReactions[mySid] ?? null : null}
                    />
                    {remoteParticipants.slice(1).map((peer) => {
                      const peerKey = peer.socketId || peer.userId;
                      return (
                        <VideoTile
                          key={peerKey}
                          stream={remoteStreams[peerKey] ?? null}
                          name={peer.name}
                          email={peer.email}
                          avatarColor={peer.avatarColor}
                          isAudioOn={peer.isAudioOn}
                          isVideoOn={peer.isVideoOn}
                          isScreenSharing={peer.isScreenSharing}
                          compact
                          activeReaction={tileReactions[peerKey] ?? null}
                        />
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className={`grid gap-4 ${gridColsClass}`}>
                    {remoteParticipants.map((peer) => {
                      const peerKey = peer.socketId || peer.userId;
                      return (
                        <VideoTile
                          key={peerKey}
                          stream={remoteStreams[peerKey] ?? null}
                          name={peer.name}
                          email={peer.email}
                          avatarColor={peer.avatarColor}
                          isAudioOn={peer.isAudioOn}
                          isVideoOn={peer.isVideoOn}
                          isScreenSharing={peer.isScreenSharing}
                          activeReaction={tileReactions[peerKey] ?? null}
                        />
                      );
                    })}

                    <VideoTile
                      stream={localStream}
                      muted
                      name={currentUserName || currentUserEmail}
                      email={currentUserEmail}
                      isAudioOn={isAudioOn}
                      isVideoOn={isVideoOn}
                      isScreenSharing={isScreenSharing}
                      isLocal
                      activeReaction={mySid ? tileReactions[mySid] ?? null : null}
                    />
                  </div>

                  {remoteParticipants.length === 0 && (
                    <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-xs text-slate-300">
                      <span>
                        Waiting for teammates to join. Share your link or paste it in another tab/Incognito window.
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyInviteLink()}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
                      >
                        {copiedInvite ? "✓ Copied!" : "Copy Invite Link"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Meeting Controls Bar */}
            <footer className="flex flex-wrap items-center justify-center gap-3 border-t border-slate-800 bg-slate-900 px-5 py-3.5">
              <button
                type="button"
                onClick={toggleMic}
                className={`rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                  isAudioOn
                    ? "bg-slate-800 text-white hover:bg-slate-700"
                    : "bg-rose-600 text-white hover:bg-rose-700"
                }`}
              >
                {isAudioOn ? "🎙️ Mic On" : "🔇 Mic Off"}
              </button>

              <button
                type="button"
                onClick={toggleCamera}
                className={`rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                  isVideoOn
                    ? "bg-slate-800 text-white hover:bg-slate-700"
                    : "bg-rose-600 text-white hover:bg-rose-700"
                }`}
              >
                {isVideoOn ? "📷 Camera On" : "🚫 Camera Off"}
              </button>

              <button
                type="button"
                onClick={() => void toggleScreenShare()}
                className={`rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                  isScreenSharing
                    ? "bg-indigo-600 text-white hover:bg-indigo-700"
                    : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                {isScreenSharing ? "🖥️ Stop Sharing" : "🖥️ Share Screen"}
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setReactionBarOpen((prev) => !prev)}
                  className={`rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                    reactionBarOpen
                      ? "bg-amber-500 text-slate-950"
                      : "bg-slate-800 text-slate-100 hover:bg-slate-700"
                  }`}
                >
                  😊 React
                </button>

                {reactionBarOpen && (
                  <div className="absolute bottom-full left-1/2 z-40 mb-3 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-slate-700 bg-slate-900 p-2 shadow-2xl">
                    {MEETING_REACTIONS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => handleSendMeetingReaction(em)}
                        className="flex h-9 w-9 items-center justify-center rounded-xl text-lg transition hover:scale-125 hover:bg-slate-800"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleLeaveMeeting}
                title="Leave only from this window; other participants stay connected"
                className="rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-rose-700"
              >
                Leave Meeting
              </button>

              {isHostSession && currentMeeting.createdBy === currentUserId && (
                confirmEndAll ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleEndForAll()}
                      className="rounded-xl bg-red-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-red-800"
                    >
                      Confirm End for Everyone?
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmEndAll(false)}
                      className="rounded-xl border border-slate-700 px-3 py-2.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmEndAll(true)}
                    title="Closes this meeting room for every participant"
                    className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-2.5 text-xs font-semibold text-rose-200 hover:bg-rose-900/60"
                  >
                    End for All
                  </button>
                )
              )}
            </footer>
          </div>
        ) : (
          <div className="kanban-scroll flex-1 space-y-6 overflow-y-auto p-6">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <form
                onSubmit={(e) => void handleStartInstantMeeting(e)}
                className="rounded-xl border border-slate-800 bg-slate-900 p-5"
              >
                <h3 className="text-sm font-bold text-white">
                  Start Instant Meeting
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Launch a WebRTC audio &amp; video room with screen sharing and generate an invite link.
                </p>
                <input
                  type="text"
                  value={newMeetingTitle}
                  onChange={(e) => setNewMeetingTitle(e.target.value)}
                  placeholder="Meeting title (e.g. Sprint Standup)"
                  className="mt-4 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="mt-3 w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-emerald-700"
                >
                  📹 Start Meeting Now
                </button>
              </form>

              <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
                <h3 className="text-sm font-bold text-white">
                  Join via Invite Link or Code
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Paste the full invite link or code — protected by workspace membership verification.
                </p>
                <div className="mt-4 flex gap-2">
                  <input
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    placeholder="Paste invite link or code..."
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!joinCodeInput.trim()}
                    onClick={() => void handleJoinByCode(joinCodeInput)}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Join
                  </button>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
                Active Meetings in This Workspace ({activeMeetings.length})
              </h3>
              {activeMeetings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 py-8 text-center text-xs text-slate-500">
                  No active meetings right now. Click &ldquo;Start Meeting Now&rdquo; to start one.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activeMeetings.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-white">
                          {m.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          Host: {m.createdByName || m.createdByEmail} ·{" "}
                          {m.participantCount} online
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleJoinByCode(m.inviteCode)}
                        className="shrink-0 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        Join Call
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
