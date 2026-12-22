import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { io, type Socket } from "socket.io-client";

import { API_BASE_URL, getAuthToken } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const SocketContext = createContext<Socket | null>(null);

// One Socket.IO connection for the signed-in user; the server puts it in that user's room
// from the session token. It reconnects by itself after the app was in the background, and
// events sent meanwhile are lost, so a listener that keeps a cache should refetch on
// "connect".
export function SocketProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const userId = auth.status === "signedIn" ? auth.user.userId : null;
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (userId === null) return;
    const connection = io(API_BASE_URL, {
      // React Native has no cookie jar to share with the polling transport.
      transports: ["websocket"],
      auth: (send) => send({ token: getAuthToken() }),
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the connection is the external system
    setSocket(connection);
    return () => {
      connection.disconnect();
      setSocket(null);
    };
  }, [userId]);

  return (
    <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>
  );
}

/** The live connection, or null while signed out. */
export function useSocket(): Socket | null {
  return useContext(SocketContext);
}
