# Megaweaving mobile

Expo (React Native) app for Megaweaving. Routes live in `src/app` (Expo Router, file-based); the four tabs are declared in `src/components/app-tabs.tsx`.

## Run it

1. Start the local services and an HTTP API instance the phone can reach over the LAN:

   ```bash
   make dev-services
   cd server && ENABLE_HTTPS=false PORT=8450 npm run dev:api
   ```

2. Start Metro:

   ```bash
   cd mobile && npm ci && npx expo start
   ```

3. Scan the QR code with the iPhone camera (Expo Go, signed in to the same Expo account as the CLI), or press `i` for the iOS simulator.

In dev the API URL is derived from the Metro host (`http://<mac-ip>:8450`, see `src/lib/api.ts`). Set `EXPO_PUBLIC_API_URL` to point elsewhere (`.env.example`).

## Auth

The app signs in with `X-Session-Transport: bearer`, stores the returned session id in the OS keychain (`expo-secure-store`) and sends it as `Authorization: Bearer <id>` (`src/lib/auth.tsx`). The web client keeps using the httpOnly cookie.

## Checks

```bash
npm run lint
npm run typecheck
npm test        # Jest (jest-expo); src/lib tests mock fetch and expo-secure-store
```

All three run in lefthook on commits that touch `mobile/`; CI does not check `mobile/` yet.
