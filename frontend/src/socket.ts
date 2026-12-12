import { io, type Socket } from "socket.io-client";

const fallbackHost =
  typeof window !== "undefined" && window.location?.hostname
    ? `${window.location.protocol}//${window.location.hostname}:5000`
    : "http://127.0.0.1:5000";

export const API_BASE_URL =
  import.meta.env.VITE_API_URL ?? fallbackHost;

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? API_BASE_URL;

export const socket: Socket = io(SOCKET_URL, {
  autoConnect: false,
  transports: ["websocket", "polling"],
  auth: (cb) => {
    cb({ token: localStorage.getItem("auth_token") ?? "" });
  },
});
