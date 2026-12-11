import { useCallback, useEffect, useRef, useState } from "react";
import { socket } from "../socket";
import { flushOfflineQueue, getOfflineQueue } from "../utils/offlineSync";

export type ConnectionStatus = "online" | "offline" | "reconnecting" | "syncing";

export function useBoardConnection(enabled: boolean) {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== "undefined" && !navigator.onLine
      ? "offline"
      : "reconnecting"
  );
  const [queuedCount, setQueuedCount] = useState<number>(
    () => getOfflineQueue().length
  );

  const isFlushingRef = useRef(false);

  const refreshQueueCount = useCallback(() => {
    setQueuedCount(getOfflineQueue().length);
  }, []);

  const syncPendingQueue = useCallback(async () => {
    if (isFlushingRef.current) return;

    const currentQueue = getOfflineQueue();
    setQueuedCount(currentQueue.length);

    if (currentQueue.length === 0) {
      if (socket.connected && navigator.onLine) {
        setConnectionStatus("online");
      }
      return;
    }

    isFlushingRef.current = true;
    setConnectionStatus("syncing");

    try {
      const summary = await flushOfflineQueue(socket, (remainingCount) => {
        setQueuedCount(remainingCount);
      });

      if (!summary.aborted && socket.connected && navigator.onLine) {
        setConnectionStatus("online");
      } else if (!navigator.onLine || !socket.connected) {
        setConnectionStatus("offline");
      }
    } finally {
      isFlushingRef.current = false;
      setQueuedCount(getOfflineQueue().length);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      if (socket.connected) socket.disconnect();
      return;
    }

    const handleConnect = () => {
      void syncPendingQueue();
    };

    const handleDisconnect = (reason: string) => {
      if (reason === "io server disconnect") {
        setConnectionStatus("offline");
      } else {
        setConnectionStatus(navigator.onLine ? "reconnecting" : "offline");
      }
    };

    const handleReconnectAttempt = () => {
      if (navigator.onLine) {
        setConnectionStatus("reconnecting");
      }
    };

    const handleConnectError = () => {
      setConnectionStatus(navigator.onLine ? "reconnecting" : "offline");
    };

    const handleBrowserOffline = () => {
      setConnectionStatus("offline");
      if (socket.connected) {
        socket.disconnect();
      }
    };

    const handleBrowserOnline = () => {
      setConnectionStatus("reconnecting");
      if (!socket.connected) {
        socket.connect();
      }
    };

    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.on("connect_error", handleConnectError);
    socket.io.on("reconnect_attempt", handleReconnectAttempt);
    window.addEventListener("offline", handleBrowserOffline);
    window.addEventListener("online", handleBrowserOnline);

    if (navigator.onLine) {
      setConnectionStatus("reconnecting");
      socket.connect();
    } else {
      setConnectionStatus("offline");
    }

    return () => {
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
      socket.off("connect_error", handleConnectError);
      socket.io.off("reconnect_attempt", handleReconnectAttempt);
      window.removeEventListener("offline", handleBrowserOffline);
      window.removeEventListener("online", handleBrowserOnline);
      socket.disconnect();
    };
  }, [enabled, syncPendingQueue]);

  return {
    connectionStatus,
    queuedCount,
    refreshQueueCount,
    syncPendingQueue,
  };
}
