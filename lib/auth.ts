import type { NextRequest } from "next/server";

export const AUTH_COOKIE_NAME = "switchboard_session";

const REQUIRED_AUTH_ENV = [
  "APP_AUTH_LOGIN",
  "APP_AUTH_PASSWORD",
  "AUTH_SESSION_SECRET",
] as const;

export function getAuthLogin() {
  return readEnv("APP_AUTH_LOGIN");
}

function getAuthPassword() {
  return readEnv("APP_AUTH_PASSWORD");
}

function getSessionSecret() {
  return readEnv("AUTH_SESSION_SECRET");
}

function readEnv(name: (typeof REQUIRED_AUTH_ENV)[number]) {
  const value = process.env[name];
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getAuthConfigError() {
  const missing = REQUIRED_AUTH_ENV.filter((name) => !readEnv(name));
  if (missing.length === 0) {
    return null;
  }

  return "Auth is not configured on the server.";
}

function normalize(value: string) {
  return value.trim().toLowerCase();
}

export function isValidLogin(identifier: string, password: string) {
  const authLogin = getAuthLogin();
  const authPassword = getAuthPassword();

  if (!authLogin || !authPassword) {
    return false;
  }

  return (
    normalize(identifier) === normalize(authLogin) && password === authPassword
  );
}

export function getSessionToken() {
  return getSessionSecret();
}

export function isAuthenticatedRequest(request: NextRequest) {
  const sessionToken = getSessionToken();
  if (!sessionToken) {
    return false;
  }

  return request.cookies.get(AUTH_COOKIE_NAME)?.value === sessionToken;
}

export function getSessionCookieConfig() {
  const sessionToken = getSessionToken();
  if (!sessionToken) {
    throw new Error("Missing AUTH_SESSION_SECRET.");
  }

  return {
    name: AUTH_COOKIE_NAME,
    value: sessionToken,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 12,
  };
}
