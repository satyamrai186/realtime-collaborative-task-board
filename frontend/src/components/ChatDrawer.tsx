import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { API_BASE_URL, socket } from "../socket";
import type {
  ChatAttachment,
  ChatConversation,
  ChatMessage,
  WorkspaceMemberInfo,
} from "../types/board";
import {
  formatFileSize,
  getAuthorizedFileUrl,
  getAvatarColor,
  getDisplayName,
  getInitials,
  uploadWorkspaceFile,
} from "../utils/avatar";

interface ChatDrawerProps {
  isOpen: boolean;
  workspaceId: string;
  currentUserId: string;
  onClose: () => void;
  onUnreadCountChange: (count: number) => void;
}

const CHAT_EMOJIS = [
  "👍",
  "❤️",
  "😂",
  "🎉",
  "🚀",
  "🔥",
  "👏",
  "🙌",
  "👀",
  "✅",
  "💡",
  "😎",
];

function generateClientMsgId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ChatDrawer({
  isOpen,
  workspaceId,
  currentUserId,
  onClose,
  onUnreadCountChange,
}: ChatDrawerProps) {
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [members, setMembers] = useState<WorkspaceMemberInfo[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingBoot, setLoadingBoot] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [composerText, setComposerText] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [sending, setSending] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [typingByConv, setTypingByConv] = useState<Record<string, Record<string, string>>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mobileShowThread, setMobileShowThread] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const typingTimerRef = useRef<number | null>(null);
  const isTypingActiveRef = useRef(false);

  const loadBootstrap = useCallback(async () => {
    setLoadingBoot(true);
    setErrorMsg(null);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/chat/bootstrap`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Failed to load team chat.");
        return;
      }
      const loadedConvs: ChatConversation[] = data.conversations ?? [];
      setConversations(loadedConvs);
      setMembers(data.members ?? []);
      setActiveConvId((prev) => {
        if (prev && loadedConvs.some((c) => c.id === prev)) return prev;
        return loadedConvs.find((c) => c.type === "group")?.id ?? loadedConvs[0]?.id ?? null;
      });
    } catch {
      setErrorMsg("Network error loading chat.");
    } finally {
      setLoadingBoot(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Keep parent unread badge updated across all conversations
  useEffect(() => {
    const total = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
    onUnreadCountChange(total);
  }, [conversations, onUnreadCountChange]);

  const markConversationRead = useCallback(async (convId: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0 } : c))
    );
    if (socket.connected) {
      socket.emit("chat_mark_read", { conversationId: convId });
    } else {
      const token = localStorage.getItem("auth_token") ?? "";
      await fetch(`${API_BASE_URL}/api/chat/conversations/${convId}/read`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
  }, []);

  const loadMessages = useCallback(async (convId: string, query: string) => {
    setLoadingMessages(true);
    setErrorMsg(null);
    const token = localStorage.getItem("auth_token") ?? "";
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/chat/conversations/${convId}/messages${qs}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Unable to fetch conversation history.");
        return;
      }
      setMessages(data.messages ?? []);
    } catch {
      setErrorMsg("Network error fetching messages.");
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !activeConvId) return;
    void loadMessages(activeConvId, searchQuery);
    void markConversationRead(activeConvId);
  }, [isOpen, activeConvId, searchQuery, loadMessages, markConversationRead]);

  useEffect(() => {
    if (isOpen && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, isOpen, activeConvId]);

  // Socket listeners (always mounted while Board is mounted so unread & presence update live)
  useEffect(() => {
    const handleNewMessage = (payload: { message: ChatMessage }) => {
      const incoming = payload.message;
      if (incoming.workspaceId !== workspaceId) return;

      const viewingThisConv = isOpen && activeConvId === incoming.conversationId;
      if (viewingThisConv) {
        setMessages((prev) => {
          if (
            prev.some(
              (m) =>
                m.id === incoming.id ||
                (incoming.clientMessageId && m.clientMessageId === incoming.clientMessageId)
            )
          ) {
            return prev;
          }
          return [...prev, incoming];
        });
        if (incoming.senderId !== currentUserId) {
          void markConversationRead(incoming.conversationId);
        }
      }

      setConversations((prev) => {
        const exists = prev.some((c) => c.id === incoming.conversationId);
        if (!exists) {
          void loadBootstrap();
          return prev;
        }
        return prev
          .map((c) => {
            if (c.id !== incoming.conversationId) return c;
            const shouldIncrement =
              incoming.senderId !== currentUserId && !viewingThisConv;
            return {
              ...c,
              lastMessageAt: incoming.createdAt,
              lastMessage: incoming,
              unreadCount: shouldIncrement ? (c.unreadCount || 0) + 1 : 0,
            };
          })
          .sort((a, b) => {
            if (a.type !== b.type) return a.type === "group" ? -1 : 1;
            return (
              new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
            );
          });
      });
    };

    const handleUpdatedMessage = (payload: { message: ChatMessage }) => {
      const updated = payload.message;
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      setConversations((prev) =>
        prev.map((c) =>
          c.lastMessage?.id === updated.id ? { ...c, lastMessage: updated } : c
        )
      );
    };

    const handleDeletedMessage = (payload: { message: ChatMessage }) => {
      const deleted = payload.message;
      setMessages((prev) => prev.map((m) => (m.id === deleted.id ? deleted : m)));
      setConversations((prev) =>
        prev.map((c) =>
          c.lastMessage?.id === deleted.id ? { ...c, lastMessage: deleted } : c
        )
      );
    };

    const handleTyping = (payload: {
      conversationId: string;
      userId: string;
      userName: string;
      isTyping: boolean;
    }) => {
      if (payload.userId === currentUserId) return;
      setTypingByConv((prev) => {
        const convMap = { ...(prev[payload.conversationId] || {}) };
        if (payload.isTyping) {
          convMap[payload.userId] = payload.userName;
        } else {
          delete convMap[payload.userId];
        }
        return { ...prev, [payload.conversationId]: convMap };
      });
    };

    const handlePresence = (payload: {
      workspaceId: string;
      userId: string;
      isOnline: boolean;
    }) => {
      if (payload.workspaceId !== workspaceId) return;
      setMembers((prev) =>
        prev.map((m) =>
          m.userId === payload.userId ? { ...m, isOnline: payload.isOnline } : m
        )
      );
      setConversations((prev) =>
        prev.map((c) => ({
          ...c,
          participants: c.participants.map((p) =>
            p.userId === payload.userId ? { ...p, isOnline: payload.isOnline } : p
          ),
        }))
      );
    };

    const handleReadUpdated = (payload: { conversationId: string }) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === payload.conversationId ? { ...c, unreadCount: 0 } : c
        )
      );
    };

    const handleReconnectRefresh = () => {
      void loadBootstrap();
      if (isOpen && activeConvId) {
        void loadMessages(activeConvId, searchQuery);
      }
    };

    socket.on("chat_message_new", handleNewMessage);
    socket.on("chat_message_updated", handleUpdatedMessage);
    socket.on("chat_message_deleted", handleDeletedMessage);
    socket.on("chat_typing", handleTyping);
    socket.on("presence_update", handlePresence);
    socket.on("chat_read_updated", handleReadUpdated);
    socket.on("connect", handleReconnectRefresh);

    return () => {
      socket.off("chat_message_new", handleNewMessage);
      socket.off("chat_message_updated", handleUpdatedMessage);
      socket.off("chat_message_deleted", handleDeletedMessage);
      socket.off("chat_typing", handleTyping);
      socket.off("presence_update", handlePresence);
      socket.off("chat_read_updated", handleReadUpdated);
      socket.off("connect", handleReconnectRefresh);
    };
  }, [
    workspaceId,
    currentUserId,
    isOpen,
    activeConvId,
    searchQuery,
    loadBootstrap,
    loadMessages,
    markConversationRead,
  ]);

  const stopTyping = useCallback(() => {
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (isTypingActiveRef.current && activeConvId && socket.connected) {
      socket.emit("chat_typing_stop", { conversationId: activeConvId });
    }
    isTypingActiveRef.current = false;
  }, [activeConvId]);

  const handleComposerChange = (val: string) => {
    setComposerText(val);
    if (!activeConvId || !socket.connected) return;

    if (!isTypingActiveRef.current && val.trim()) {
      isTypingActiveRef.current = true;
      socket.emit("chat_typing_start", { conversationId: activeConvId });
    }
    if (typingTimerRef.current !== null) {
      window.clearTimeout(typingTimerRef.current);
    }
    typingTimerRef.current = window.setTimeout(() => {
      stopTyping();
    }, 2200);
  };

  const handleStartDirectChat = async (targetUserId: string) => {
    setErrorMsg(null);
    const existing = conversations.find(
      (c) =>
        c.type === "direct" && c.participants.some((p) => p.userId === targetUserId)
    );
    if (existing) {
      setActiveConvId(existing.id);
      setMobileShowThread(true);
      return;
    }

    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/chat/direct`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ targetUserId }),
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Could not start direct message.");
        return;
      }
      const created: ChatConversation = data.conversation;
      setConversations((prev) =>
        prev.some((c) => c.id === created.id) ? prev : [...prev, created]
      );
      setActiveConvId(created.id);
      setMobileShowThread(true);
    } catch {
      setErrorMsg("Network error starting direct chat.");
    }
  };

  const handleFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadingFile(true);
    setErrorMsg(null);
    try {
      const uploaded = await uploadWorkspaceFile(workspaceId, file);
      setPendingAttachments((prev) => [...prev, uploaded].slice(0, 5));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "File upload failed.");
    } finally {
      setUploadingFile(false);
    }
  };

  const handleSendMessage = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeConvId || sending) return;
    const text = composerText.trim();
    if (!text && pendingAttachments.length === 0) return;

    stopTyping();
    setSending(true);
    setErrorMsg(null);
    const clientMessageId = generateClientMsgId();

    try {
      if (socket.connected) {
        const res = await new Promise<{
          ok?: boolean;
          message?: ChatMessage;
          error?: string;
        }>((resolve) => {
          socket.emit(
            "chat_send_message",
            {
              conversationId: activeConvId,
              body: text,
              attachments: pendingAttachments,
              clientMessageId,
            },
            resolve
          );
        });
        if (!res?.ok) {
          setErrorMsg(res?.error ?? "Failed to send message.");
          return;
        }
      } else {
        const token = localStorage.getItem("auth_token") ?? "";
        const resp = await fetch(
          `${API_BASE_URL}/api/chat/conversations/${activeConvId}/messages`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              body: text,
              attachments: pendingAttachments,
              clientMessageId,
            }),
          }
        );
        const data = await resp.json();
        if (!resp.ok) {
          setErrorMsg(data.error ?? "Failed to send message.");
          return;
        }
      }

      setComposerText("");
      setPendingAttachments([]);
      setEmojiPickerOpen(false);
    } catch {
      setErrorMsg("Network error sending message.");
    } finally {
      setSending(false);
    }
  };

  const handleSaveEdit = async (messageId: string) => {
    const trimmed = editingBody.trim();
    if (!trimmed) return;
    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(`${API_BASE_URL}/api/chat/messages/${messageId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ body: trimmed }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setErrorMsg(data.error ?? "Failed to edit message.");
      return;
    }
    setEditingMsgId(null);
    setEditingBody("");
  };

  const handleDeleteMsg = async (messageId: string) => {
    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(`${API_BASE_URL}/api/chat/messages/${messageId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      setErrorMsg(data.error ?? "Failed to delete message.");
    }
  };

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeConvId) ?? null,
    [conversations, activeConvId]
  );

  const activeTypers = useMemo(() => {
    if (!activeConvId) return [];
    return Object.values(typingByConv[activeConvId] || {});
  }, [activeConvId, typingByConv]);

  const otherMembers = useMemo(
    () => members.filter((m) => m.userId !== currentUserId),
    [members, currentUserId]
  );

  if (!isOpen) return null;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="flex h-full w-full max-w-4xl flex-col bg-white text-slate-900 shadow-2xl">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-slate-200 bg-gradient-to-r from-indigo-600 to-purple-600 px-5 py-3.5 text-white">
          <div className="flex items-center gap-2.5">
            {mobileShowThread && (
              <button
                type="button"
                onClick={() => setMobileShowThread(false)}
                className="rounded-md bg-white/15 px-2 py-1 text-xs font-semibold md:hidden"
              >
                ← Chats
              </button>
            )}
            <span className="text-lg">💬</span>
            <div>
              <h2 className="text-sm font-bold tracking-tight">Team Chat</h2>
              <p className="text-[11px] text-white/80">
                Real-time workspace channel &amp; private 1:1 messages
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25"
          >
            ✕ Close
          </button>
        </header>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Sidebar: Channels & Direct Messages */}
          <aside
            className={`kanban-scroll w-full shrink-0 flex-col border-r border-slate-200 bg-slate-50 p-3 md:flex md:w-72 ${
              mobileShowThread ? "hidden" : "flex"
            }`}
          >
            <div className="mb-4">
              <h3 className="mb-1.5 px-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Workspace Channel
              </h3>
              {loadingBoot && conversations.length === 0 ? (
                <p className="px-2 text-xs text-slate-400">Loading channels...</p>
              ) : (
                conversations
                  .filter((c) => c.type === "group")
                  .map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => {
                        setActiveConvId(conv.id);
                        setMobileShowThread(true);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition ${
                        activeConvId === conv.id
                          ? "bg-indigo-600 text-white shadow-xs"
                          : "text-slate-700 hover:bg-slate-200/70"
                      }`}
                    >
                      <span className="truncate">{conv.name}</span>
                      {conv.unreadCount > 0 && (
                        <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {conv.unreadCount}
                        </span>
                      )}
                    </button>
                  ))
              )}
            </div>

            <div className="flex-1 overflow-y-auto">
              <h3 className="mb-1.5 px-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Direct Messages ({otherMembers.length})
              </h3>
              <div className="space-y-1">
                {otherMembers.map((member) => {
                  const dm = conversations.find(
                    (c) =>
                      c.type === "direct" &&
                      c.participants.some((p) => p.userId === member.userId)
                  );
                  const unread = dm?.unreadCount ?? 0;
                  const isActive = dm && activeConvId === dm.id;
                  const display = getDisplayName(member.name, member.email);

                  return (
                    <button
                      key={member.userId}
                      type="button"
                      onClick={() => void handleStartDirectChat(member.userId)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition ${
                        isActive
                          ? "bg-indigo-600 text-white shadow-xs"
                          : "text-slate-700 hover:bg-slate-200/70"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="relative shrink-0">
                          <span
                            style={{
                              backgroundColor: getAvatarColor(
                                member.avatarColor,
                                member.email
                              ),
                            }}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white"
                          >
                            {getInitials(member.name, member.email)}
                          </span>
                          <span
                            title={member.isOnline ? "Online" : "Offline"}
                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${
                              member.isOnline ? "bg-emerald-500" : "bg-slate-400"
                            }`}
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold">{display}</p>
                          <p
                            className={`truncate text-[10px] ${
                              isActive ? "text-indigo-100" : "text-slate-400"
                            }`}
                          >
                            {member.isOnline ? "Online" : "Offline"} · {member.role}
                          </p>
                        </div>
                      </div>

                      {unread > 0 && (
                        <span className="ml-2 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {unread}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Message Thread Panel */}
          <section
            className={`flex flex-1 flex-col overflow-hidden bg-white ${
              mobileShowThread ? "flex" : "hidden md:flex"
            }`}
          >
            {/* Thread Sub-Header + Search */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
              <div>
                <h3 className="text-sm font-bold text-slate-800">
                  {activeConv?.name ?? "Select a conversation"}
                </h3>
                {activeConv?.type === "direct" && activeConv.participants.length > 0 && (
                  <p className="text-[11px] text-slate-500">
                    {activeConv.participants
                      .filter((p) => p.userId !== currentUserId)
                      .map((p) => `${p.email} (${p.isOnline ? "Online" : "Offline"})`)
                      .join(", ")}
                  </p>
                )}
              </div>

              <div className="relative w-full sm:w-56">
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search messages..."
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {errorMsg && (
              <div className="mx-4 mt-2 flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                <span>{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="font-semibold hover:underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Messages Scroll */}
            <div className="kanban-scroll flex-1 space-y-3 overflow-y-auto p-4">
              {loadingMessages ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  Loading chat history...
                </p>
              ) : messages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center">
                  <p className="text-xs font-semibold text-slate-600">
                    {searchQuery
                      ? "No matching messages found."
                      : "No messages yet."}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Start the conversation below with your team!
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const isMine = msg.senderId === currentUserId;
                  return (
                    <div
                      key={msg.id}
                      className={`group flex gap-2.5 ${
                        isMine ? "flex-row-reverse" : ""
                      }`}
                    >
                      <span
                        style={{
                          backgroundColor: getAvatarColor(
                            msg.senderAvatarColor,
                            msg.senderEmail
                          ),
                        }}
                        className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                      >
                        {getInitials(msg.senderName, msg.senderEmail)}
                      </span>

                      <div
                        className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-xs shadow-2xs ${
                          msg.isDeleted
                            ? "border border-slate-200 bg-slate-50 text-slate-400 italic"
                            : isMine
                              ? "bg-indigo-600 text-white"
                              : "border border-slate-200 bg-slate-100 text-slate-800"
                        }`}
                      >
                        <div
                          className={`mb-1 flex items-center gap-2 text-[10px] ${
                            isMine && !msg.isDeleted
                              ? "text-indigo-100"
                              : "text-slate-400"
                          }`}
                        >
                          <span className="font-semibold">{msg.senderName}</span>
                          <span>
                            {new Date(msg.createdAt).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          {msg.isEdited && !msg.isDeleted && <span>(edited)</span>}
                        </div>

                        {msg.isDeleted ? (
                          <p>Message deleted</p>
                        ) : editingMsgId === msg.id ? (
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={editingBody}
                              onChange={(e) => setEditingBody(e.target.value)}
                              className="w-full rounded border border-white/40 bg-white px-2 py-1 text-xs text-slate-900 focus:outline-none"
                            />
                            <div className="flex gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() => void handleSaveEdit(msg.id)}
                                className="rounded bg-white px-2 py-0.5 font-semibold text-indigo-700"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMsgId(null)}
                                className="text-indigo-100 hover:underline"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {msg.body && (
                              <p className="whitespace-pre-wrap leading-relaxed">
                                {msg.body}
                              </p>
                            )}

                            {msg.attachments.length > 0 && (
                              <div className="mt-2 space-y-1.5">
                                {msg.attachments.map((att) => {
                                  const fileUrl = getAuthorizedFileUrl(att.fileId);
                                  const isImage = att.mimeType.startsWith("image/");
                                  return isImage ? (
                                    <a
                                      key={att.fileId}
                                      href={fileUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="block overflow-hidden rounded-lg border border-black/10"
                                    >
                                      <img
                                        src={fileUrl}
                                        alt={att.fileName}
                                        className="max-h-44 w-auto object-cover"
                                      />
                                    </a>
                                  ) : (
                                    <a
                                      key={att.fileId}
                                      href={fileUrl}
                                      download={att.fileName}
                                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
                                        isMine
                                          ? "border-indigo-400 bg-indigo-700 text-white"
                                          : "border-slate-300 bg-white text-slate-700"
                                      }`}
                                    >
                                      <span className="truncate">📎 {att.fileName}</span>
                                      <span className="shrink-0 opacity-75">
                                        {formatFileSize(att.size)}
                                      </span>
                                    </a>
                                  );
                                })}
                              </div>
                            )}

                            {isMine && (
                              <div className="mt-1 flex justify-end gap-2 text-[10px] text-indigo-200 opacity-0 transition group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(msg.id);
                                    setEditingBody(msg.body);
                                  }}
                                  className="hover:text-white hover:underline"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteMsg(msg.id)}
                                  className="hover:text-rose-200 hover:underline"
                                >
                                  Delete
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Typing Indicator */}
            {activeTypers.length > 0 && (
              <div className="px-4 pb-1 text-[11px] font-medium text-indigo-600">
                {activeTypers.join(", ")}{" "}
                {activeTypers.length === 1 ? "is typing..." : "are typing..."}
              </div>
            )}

            {/* Pending Attachments Preview */}
            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5 border-t border-slate-100 bg-slate-50 px-4 py-2">
                {pendingAttachments.map((att) => (
                  <span
                    key={att.fileId}
                    className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-800"
                  >
                    <span>📎 {att.fileName}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) =>
                          prev.filter((item) => item.fileId !== att.fileId)
                        )
                      }
                      className="text-indigo-500 hover:text-rose-600"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Composer */}
            <form
              onSubmit={(e) => void handleSendMessage(e)}
              className="relative flex items-center gap-2 border-t border-slate-200 bg-white p-3"
            >
              <input
                ref={fileInputRef}
                type="file"
                onChange={(e) => void handleFileSelect(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingFile || !activeConvId}
                onClick={() => fileInputRef.current?.click()}
                title="Attach file (max 5 MB)"
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                {uploadingFile ? "..." : "📎"}
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setEmojiPickerOpen((prev) => !prev)}
                  title="Insert emoji"
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs text-slate-600 hover:bg-slate-100"
                >
                  😊
                </button>
                {emojiPickerOpen && (
                  <div className="absolute bottom-full left-0 z-30 mb-2 grid w-48 grid-cols-6 gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                    {CHAT_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => handleComposerChange(`${composerText}${em}`)}
                        className="rounded p-1 text-base hover:bg-slate-100"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <input
                type="text"
                value={composerText}
                disabled={!activeConvId}
                onChange={(e) => handleComposerChange(e.target.value)}
                placeholder={
                  activeConv
                    ? `Message ${activeConv.name}...`
                    : "Select a conversation..."
                }
                className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
              />

              <button
                type="submit"
                disabled={
                  sending ||
                  !activeConvId ||
                  (!composerText.trim() && pendingAttachments.length === 0)
                }
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
              >
                {sending ? "Sending..." : "Send"}
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
