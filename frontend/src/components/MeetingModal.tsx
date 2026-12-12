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
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream && (isVideoOn || isScreenSharing)) {
      el.srcObject = stream;
    } else {
      el.srcObject = null;
    }
  }, [stream, isVideoOn, isScreenSharing]);

  const showVideo = Boolean(stream && (isVideoOn || isScreenSharing));

  return (
    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-lg">
      {showVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex flex-col items-center gap-2">
          <div
            style={{ backgroundColor: getAvatarColor(avatarColor, email) }}
            className="flex h-16 w-16 items-center justify-center rounded-full text-lg font-bold text-white shadow-md"
          >
            {getInitials(name, email)}
          </div>
          <span className="text-xs font-medium text-slate-300">Camera Off</span>
        </div>
      )}

      {/* Always render hidden audio element for remote audio-only streams */}
      {!muted && stream && !showVideo && (
        <audio
          autoPlay
          ref={(el) => {
            if (el && el.srcObject !== stream) {
              el.srcObject = stream;
            }
          }}
        />
      )}

      <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center justify-between rounded-lg bg-black/60 px-2.5 py-1 text-xs text-white backdrop-blur-xs">
        <span className="truncate font-medium">
          {name} {isLocal ? "(You)" : ""}
        </span>
        <div className="flex items-center gap-1.5 text-[11px]">
          {isScreenSharing && (
            <span className="rounded bg-indigo-500/80 px-1.5 py-0.5 text-[10px] font-semibold">
              Screen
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
  const [participants, setParticipants] = useState<MeetingParticipantInfo[]>([]);
  const [connState, setConnState] = useState<MeetingConnectionState>("idle");
  const [newMeetingTitle, setNewMeetingTitle] = useState("");
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [isAudioOn, setIsAudioOn] = useState(true);
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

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
        video: true,
      });
      localStreamRef.current = stream;
      cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
      setLocalStream(stream);
      setIsAudioOn(stream.getAudioTracks().some((t) => t.enabled));
      setIsVideoOn(stream.getVideoTracks().some((t) => t.enabled));
      return { stream, audio: true, video: true };
    } catch {
      // Fallback: try audio-only when webcam missing or denied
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
            ? `Microphone/Camera permission denied (${err.message}). Connected in listen-only mode.`
            : "Microphone/Camera permission denied. Connected in listen-only mode."
        );
        setIsAudioOn(false);
        setIsVideoOn(false);
        return { stream: null as MediaStream | null, audio: false, video: false };
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    (remoteUserId: string, meetingId: string): RTCPeerConnection => {
      const existing = peerConnsRef.current.get(remoteUserId);
      if (existing) {
        existing.close();
        peerConnsRef.current.delete(remoteUserId);
      }

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          socket.emit("meeting_signal_ice", {
            meetingId,
            targetUserId: remoteUserId,
            candidate: evt.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (evt) => {
        const [remoteStream] = evt.streams;
        if (remoteStream) {
          setRemoteStreams((prev) => ({
            ...prev,
            [remoteUserId]: remoteStream,
          }));
        } else {
          setRemoteStreams((prev) => {
            const current = prev[remoteUserId] || new MediaStream();
            current.addTrack(evt.track);
            return { ...prev, [remoteUserId]: current };
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setConnState("connected");
        } else if (pc.connectionState === "disconnected") {
          setConnState("reconnecting");
        }
      };

      peerConnsRef.current.set(remoteUserId, pc);
      return pc;
    },
    []
  );

  const flushQueuedIce = async (remoteUserId: string, pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current.get(remoteUserId);
    if (!queued || queued.length === 0) return;
    pendingIceRef.current.delete(remoteUserId);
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

      const media = await acquireLocalMedia();
      activeMeetingIdRef.current = meeting.id;
      setCurrentMeeting(meeting);

      const joinRes = await new Promise<{
        ok?: boolean;
        error?: string;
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

      if (joinRes.iceServers?.length) {
        iceServersRef.current = joinRes.iceServers;
      }

      const list = joinRes.participants ?? [];
      setParticipants(list);
      setConnState("connected");

      // Initiate WebRTC offer to all existing peers in the meeting
      for (const peer of list) {
        if (peer.userId === currentUserId) continue;
        const pc = createPeerConnection(peer.userId, meeting.id);
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        socket.emit("meeting_signal_offer", {
          meetingId: meeting.id,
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
        await enterMeetingRoom(data.meeting, data.iceServers ?? []);
      } catch {
        setErrorMsg("Network error joining meeting.");
      }
    },
    [enterMeetingRoom]
  );

  // Handle incoming deep-linked ?meeting=inviteCode automatically when opened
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
    setParticipants([]);
    setConnState("idle");
    void loadWorkspaceMeetings();
  }, [closeAllPeersAndMedia, loadWorkspaceMeetings]);

  // WebRTC & Participant Socket Listeners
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
      participants: MeetingParticipantInfo[];
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      setParticipants(payload.participants);
      const pc = peerConnsRef.current.get(payload.userId);
      if (pc) {
        pc.close();
        peerConnsRef.current.delete(payload.userId);
      }
      pendingIceRef.current.delete(payload.userId);
      setRemoteStreams((prev) => {
        const next = { ...prev };
        delete next[payload.userId];
        return next;
      });
    };

    const handleMediaStateUpdated = (payload: {
      meetingId: string;
      userId: string;
      isAudioOn: boolean;
      isVideoOn: boolean;
      isScreenSharing: boolean;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      setParticipants((prev) =>
        prev.map((p) =>
          p.userId === payload.userId
            ? {
                ...p,
                isAudioOn: payload.isAudioOn,
                isVideoOn: payload.isVideoOn,
                isScreenSharing: payload.isScreenSharing,
              }
            : p
        )
      );
    };

    const handleOffer = async (payload: {
      meetingId: string;
      fromUserId: string;
      offer: RTCSessionDescriptionInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const pc = createPeerConnection(payload.fromUserId, payload.meetingId);
      await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));
      await flushQueuedIce(payload.fromUserId, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("meeting_signal_answer", {
        meetingId: payload.meetingId,
        targetUserId: payload.fromUserId,
        answer: pc.localDescription,
      });
    };

    const handleAnswer = async (payload: {
      meetingId: string;
      fromUserId: string;
      answer: RTCSessionDescriptionInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const pc = peerConnsRef.current.get(payload.fromUserId);
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
      await flushQueuedIce(payload.fromUserId, pc);
    };

    const handleIce = async (payload: {
      meetingId: string;
      fromUserId: string;
      candidate: RTCIceCandidateInit;
    }) => {
      if (payload.meetingId !== activeMeetingIdRef.current) return;
      const pc = peerConnsRef.current.get(payload.fromUserId);
      if (!pc || !pc.remoteDescription) {
        const list = pendingIceRef.current.get(payload.fromUserId) ?? [];
        list.push(payload.candidate);
        pendingIceRef.current.set(payload.fromUserId, list);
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
        setParticipants([]);
        setConnState("idle");
      }
      void loadWorkspaceMeetings();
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
    };
  }, [createPeerConnection, closeAllPeersAndMedia, loadWorkspaceMeetings]);

  // Clean up media on unmount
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
    window.setTimeout(() => setCopiedInvite(false), 2000);
  };

  if (!isOpen) return null;

  const remoteParticipants = participants.filter((p) => p.userId !== currentUserId);

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !currentMeeting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-2 backdrop-blur-xs sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-5 py-3.5">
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
                    ? "WebRTC Peer-to-Peer Audio & Video"
                    : connState === "joining"
                      ? "Connecting to WebRTC peers..."
                      : connState === "permission_error"
                        ? "Connected (Listen-Only Mode)"
                        : connState === "reconnecting"
                          ? "Reconnecting..."
                          : `Connected · ${participants.length} ${
                              participants.length === 1 ? "participant" : "participants"
                            }`}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {currentMeeting && (
              <button
                type="button"
                onClick={() => void copyInviteLink()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                {copiedInvite
                  ? "✓ Invite Copied!"
                  : `🔗 Copy Link (${currentMeeting.inviteCode})`}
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
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* Video Stage */}
            <div className="kanban-scroll flex-1 overflow-y-auto p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {/* Local Peer */}
                <VideoTile
                  stream={localStream}
                  muted
                  name={currentUserName || currentUserEmail}
                  email={currentUserEmail}
                  isAudioOn={isAudioOn}
                  isVideoOn={isVideoOn}
                  isScreenSharing={isScreenSharing}
                  isLocal
                />

                {/* Remote Peers */}
                {remoteParticipants.map((peer) => (
                  <VideoTile
                    key={peer.userId}
                    stream={remoteStreams[peer.userId] ?? null}
                    name={peer.name}
                    email={peer.email}
                    avatarColor={peer.avatarColor}
                    isAudioOn={peer.isAudioOn}
                    isVideoOn={peer.isVideoOn}
                    isScreenSharing={peer.isScreenSharing}
                  />
                ))}
              </div>
            </div>

            {/* Meeting Controls Bar */}
            <footer className="flex flex-wrap items-center justify-center gap-3 border-t border-slate-800 bg-slate-900 px-5 py-4">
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

              <button
                type="button"
                onClick={handleLeaveMeeting}
                className="rounded-xl bg-rose-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-rose-700"
              >
                Leave Meeting
              </button>

              {currentMeeting.createdBy === currentUserId && (
                <button
                  type="button"
                  onClick={() => void handleEndForAll()}
                  className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-2.5 text-xs font-semibold text-rose-200 hover:bg-rose-900/60"
                >
                  End for All
                </button>
              )}
            </footer>
          </div>
        ) : (
          <div className="kanban-scroll flex-1 space-y-6 overflow-y-auto p-6">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {/* Start Instant Meeting */}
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

              {/* Join by Invite Code */}
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
                <h3 className="text-sm font-bold text-white">
                  Join via Invite Link or Code
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Protected by workspace membership verification.
                </p>
                <div className="mt-4 flex gap-2">
                  <input
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    placeholder="Paste invite code..."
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

            {/* Active Workspace Meetings */}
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
