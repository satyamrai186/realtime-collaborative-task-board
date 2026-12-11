import { io, type Socket } from "socket.io-client";

export const API_BASE_URL =
  import.meta.env.VITE_API_URL ?? "http://127.0.0.1:5000";

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? API_BASE_URL;

export const socket: Socket = io(SOCKET_URL, {
  autoConnect: false,
  transports: ["websocket", "polling"],
  auth: (cb) => {
    cb({ token: localStorage.getItem("auth_token") ?? "" });
  },
});
