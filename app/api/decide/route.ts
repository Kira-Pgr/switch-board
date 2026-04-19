import { NextResponse } from "next/server";
import type { FailureSimulation } from "@/lib/agent/engine";
import { runAgentTurn } from "@/lib/agent/engine";
import { createInitialAgentState } from "@/lib/agent/tools";
import type { AgentState } from "@/lib/agent/types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      state?: AgentState | null;
      actionText?: string;
      simulation?: FailureSimulation | null;
    };

    const actionText = body.actionText?.trim();
    if (!actionText) {
      return NextResponse.json(
        { error: "An action is required." },
        { status: 400 },
      );
    }

    const nextState = await runAgentTurn(
      body.state ?? createInitialAgentState(),
      actionText,
      {
        simulation: body.simulation ?? null,
      },
    );

    return NextResponse.json({ state: nextState });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown server error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
