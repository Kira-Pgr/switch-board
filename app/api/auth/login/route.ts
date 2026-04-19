import { NextResponse } from "next/server";
import {
  getAuthConfigError,
  getSessionCookieConfig,
  isValidLogin,
} from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const authConfigError = getAuthConfigError();
    if (authConfigError) {
      return NextResponse.json({ error: authConfigError }, { status: 503 });
    }

    const body = (await request.json()) as {
      identifier?: string;
      password?: string;
    };

    if (!isValidLogin(body.identifier ?? "", body.password ?? "")) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 },
      );
    }

    const response = NextResponse.json({ ok: true });
    response.cookies.set(getSessionCookieConfig());
    return response;
  } catch {
    return NextResponse.json({ error: "Invalid login request." }, { status: 400 });
  }
}
