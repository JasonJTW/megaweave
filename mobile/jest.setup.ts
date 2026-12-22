// src/lib/api.ts resolves the base URL at import time; tests have no Metro host.
process.env.EXPO_PUBLIC_API_URL = "http://api.test";
process.env.EXPO_PUBLIC_CDN_URL = "http://cdn.test";
process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY = "test-key";
