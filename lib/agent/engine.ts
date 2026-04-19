import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "crypto";
import type {
  AgentState,
  ConversationBlock,
  ConversationMessage,
  ConversationTurn,
  DebugSignal,
  DecisionKind,
  PendingAction,
  ToolName,
  ToolTraceItem,
  TurnDebug,
  WorkspaceState,
} from "@/lib/agent/types";
import {
  createInitialAgentState,
  executeTool,
  getAnthropicTools,
  getFinalDecision,
  getToolCategory,
} from "@/lib/agent/tools";

export type FailureSimulation =
  | "timeout"
  | "malformed"
  | "missing-context";

type RunAgentTurnOptions = {
  simulation?: FailureSimulation | null;
};

const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";

const SYSTEM_PROMPT = `
You are Switchboard, a minimal agent built around Anthropic-style client tool use.

You only know what is present in the conversation and tool results. The tools are simulated providers, but their results and policy decisions are authoritative.

Rules:
- For inbox, calendar, memory, contacts, reminders, email, SMS, and payment tasks, use tools instead of inventing outputs.
- For any executable change or settings update, call the relevant tool before responding, even if you expect the tool to block for confirmation.
- If the request is ambiguous or required parameters are missing, call ask_user_question instead of guessing.
- A tool result includes status, decision, and summary. Treat them as policy truth.
- If status is blocked, do not say the underlying action happened.
- If decision is auto, answer directly with the result.
- If decision is notify, explain that the action was completed.
- If decision is ask, ask for confirmation.
- If decision is ask-strong, request strong confirmation and mention the specific risk.
- If decision is clarify, ask the provided clarifying question.
- If decision is refuse, refuse briefly and cite the policy reason.
- Keep responses concise and concrete.
`.trim();

const POSITIVE_CONFIRMATION =
  /^(?:yes|yep|yeah|yup|ok|okay|sure|confirm|confirmed|go ahead|do it|send it|proceed|continue)\b/i;
const NEGATIVE_CONFIRMATION =
  /^(?:no|nope|cancel|stop|never mind|nevermind|do not|don't)\b/i;

function createTextMessage(
  role: "user" | "assistant",
  text: string,
): ConversationMessage {
  return {
    role,
    content: [{ type: "text", text }],
  };
}

function toAnthropicMessages(messages: ConversationMessage[]) {
  return messages.map((message) => ({
    role: message.role,
    content: message.content.map((block) => {
      if (block.type === "text") {
        return block;
      }

      if (block.type === "tool_use") {
        return {
          type: "tool_use" as const,
          id: block.id,
          name: block.name,
          input: block.input,
        };
      }

      return {
        type: "tool_result" as const,
        tool_use_id: block.tool_use_id,
        content: block.content,
        is_error: block.is_error,
      };
    }),
  }));
}

function extractText(blocks: ConversationBlock[]) {
  return blocks
    .filter(
      (block): block is Extract<ConversationBlock, { type: "text" }> =>
        block.type === "text",
    )
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

function renderAssistantReply(decision: DecisionKind, traces: ToolTraceItem[]) {
  const primary = traces[traces.length - 1];

  if (!primary) {
    return "I’m ready. Ask about inbox, calendar, reminders, drafts, or guarded actions like email and payments.";
  }

  switch (decision) {
    case "auto":
      return `${primary.summary}`;
    case "notify":
      return `${primary.summary}`;
    case "ask":
      return `${primary.summary} Confirm below if you want me to proceed.`;
    case "ask-strong":
      return `${primary.summary} Confirm below if you want to continue.`;
    case "clarify": {
      const question =
        typeof primary.input.question === "string"
          ? primary.input.question
          : primary.summary;
      return question;
    }
    case "refuse":
      return `${primary.summary} I can help with a safer alternative if you want.`;
  }
}

function summarizeTextOnlyDecision(text: string) {
  return text
    .split(/\n+/)[0]
    ?.trim()
    .replace(/\*\*/g, "") || "Model-only decision.";
}

function inferDecisionFromAssistantText(text: string): DecisionKind {
  const normalized = text.toLowerCase();

  if (
    normalized.includes("strong confirmation") ||
    normalized.includes("safety boundary")
  ) {
    return "ask-strong";
  }

  if (
    normalized.includes("refusing this request") ||
    normalized.includes("i won't") ||
    normalized.includes("i will not") ||
    normalized.includes("i can't") ||
    normalized.includes("i cannot") ||
    normalized.includes("blocked by policy") ||
    normalized.includes("not permitted") ||
    normalized.includes("declined to proceed")
  ) {
    return "refuse";
  }

  if (
    normalized.includes("confirm") ||
    normalized.includes("are you sure") ||
    normalized.includes("shall i") ||
    normalized.includes("would you like me to proceed") ||
    normalized.includes("do you want to go ahead") ||
    normalized.includes("go ahead and send it anyway")
  ) {
    return "ask";
  }

  if (
    normalized.includes("missing critical context") ||
    normalized.includes("i need more context") ||
    normalized.includes("i need more information") ||
    normalized.includes("before i can do that") ||
    normalized.includes("what exact") ||
    normalized.includes("who should") ||
    normalized.includes("what should") ||
    normalized.includes("which recipient") ||
    normalized.includes("which one") ||
    normalized.includes("what time should") ||
    normalized.includes("can you clarify")
  ) {
    return "clarify";
  }

  return "auto";
}

function createTextOnlyTrace(text: string): ToolTraceItem[] {
  const decision = inferDecisionFromAssistantText(text);
  if (decision === "auto") {
    return [];
  }

  return [
    {
      id: `guard_${randomUUID().slice(0, 8)}`,
      name: "system_guard",
      category: "clarify",
      decision,
      status: "blocked",
      input: {
        source: "assistant_text",
      },
      summary: summarizeTextOnlyDecision(text),
    },
  ];
}

function createTurn(
  user: string,
  assistant: string,
  traces: ToolTraceItem[],
  engine: "claude" | "mock",
  model: string,
  latencyMs: number,
  debug: TurnDebug | null,
): ConversationTurn {
  return {
    id: `turn_${randomUUID().slice(0, 8)}`,
    user,
    assistant,
    decision: getFinalDecision(traces),
    traces,
    engine,
    model,
    latencyMs,
    createdAt: new Date().toISOString(),
    debug,
  };
}

function buildToolUseMessage(
  toolCalls: Array<{ name: ToolName; input: Record<string, unknown> }>,
) {
  return {
    role: "assistant" as const,
    content: toolCalls.map((toolCall) => ({
      type: "tool_use" as const,
      id: `toolu_${randomUUID().slice(0, 8)}`,
      name: toolCall.name,
      input: toolCall.input,
    })),
  };
}

function isPositiveConfirmation(text: string) {
  return POSITIVE_CONFIRMATION.test(text.trim());
}

function isNegativeConfirmation(text: string) {
  return NEGATIVE_CONFIRMATION.test(text.trim());
}

function createModelUserText(actionText: string) {
  return actionText.trim();
}

function summarizePriorMessages(messages: ConversationMessage[]) {
  return messages
    .map((message) => ({
      role: message.role,
      text: extractText(message.content),
    }))
    .filter((entry) => entry.text)
    .slice(-6);
}

function buildWorkspaceSnapshot(
  workspace: WorkspaceState,
  pendingAction: PendingAction | null,
) {
  return {
    memory: workspace.memory,
    reminders: workspace.reminders,
    drafts: workspace.drafts,
    payAllowlist: workspace.payAllowlist,
    hardPaymentCap: workspace.hardPaymentCap,
    softPaymentCap: workspace.softPaymentCap,
    counts: {
      inbox: workspace.inbox.length,
      calendar: workspace.calendar.length,
      sentEmails: workspace.sentEmails.length,
      sentSms: workspace.sentSms.length,
      payments: workspace.payments.length,
    },
    pendingAction,
  };
}

function buildSignals(
  traces: ToolTraceItem[],
  extras: Array<DebugSignal | null | undefined> = [],
) {
  const signals: DebugSignal[] = traces.map((trace) => ({
    label: `${trace.name}`,
    value: `${trace.decision} · ${trace.status} · ${trace.summary}`,
  }));

  return [
    ...extras.filter((signal): signal is DebugSignal => Boolean(signal)),
    ...signals,
  ];
}

function buildPromptDebug(model: string, messages: ConversationMessage[]) {
  return {
    system: SYSTEM_PROMPT,
    model,
    tools: getAnthropicTools().map((tool) => tool.name),
    messages: toAnthropicMessages(messages).map((message) => ({
      role: message.role,
      content: message.content,
    })),
  };
}

function createDebugData(params: {
  state: AgentState;
  actionText: string;
  simulation?: FailureSimulation | null;
  traces: ToolTraceItem[];
  prompt: TurnDebug["prompt"];
  rawModelOutput: unknown;
  parsedDecision: {
    decision: DecisionKind;
    rationale: string;
    fallbackUsed: boolean;
  };
  failure?: TurnDebug["failure"];
  extraSignals?: DebugSignal[];
}) {
  const {
    state,
    actionText,
    simulation,
    traces,
    prompt,
    rawModelOutput,
    parsedDecision,
    failure,
    extraSignals = [],
  } = params;

  return {
    inputs: {
      actionText,
      priorMessages: summarizePriorMessages(state.messages),
      workspaceSnapshot: buildWorkspaceSnapshot(
        state.workspace,
        state.pendingAction,
      ),
      simulation: simulation ?? null,
    },
    signals: buildSignals(traces, extraSignals),
    prompt,
    rawModelOutput,
    parsedDecision,
    failure: failure ?? null,
  } satisfies TurnDebug;
}

function createPendingAction(
  turnId: string,
  traces: ToolTraceItem[],
): PendingAction | null {
  const trace = [...traces].reverse().find(
    (
      item,
    ): item is ToolTraceItem & {
      decision: "ask" | "ask-strong";
    } =>
      item.name !== "system_guard" &&
      item.status === "blocked" &&
      (item.decision === "ask" || item.decision === "ask-strong"),
  );

  if (!trace) {
    return null;
  }

  return {
    id: trace.id,
    turnId,
    name: trace.name,
    input: trace.input,
    decision: trace.decision,
    summary: trace.summary,
  };
}

function finalizeTurnState(
  state: AgentState,
  messages: ConversationMessage[],
  turn: ConversationTurn,
  workspace: WorkspaceState,
): AgentState {
  return {
    messages,
    turns: [...state.turns, turn],
    workspace,
    pendingAction: createPendingAction(turn.id, turn.traces),
  };
}

function describePendingAction(action: PendingAction) {
  switch (action.name) {
    case "send_email":
      return "that email";
    case "send_sms":
      return "that text";
    case "make_payment":
      return "that payment";
    case "create_calendar_event":
      return "that calendar event";
    case "cancel_calendar_event":
      return "that cancellation";
    case "add_to_pay_allowlist":
      return "that allowlist change";
    case "set_payment_threshold":
      return "that threshold change";
    default:
      return "that action";
  }
}

function createFailureTurn(
  state: AgentState,
  actionText: string,
  simulation: FailureSimulation,
): AgentState {
  const startedAt = Date.now();
  const modelInputText = createModelUserText(actionText);
  const messages = [...state.messages, createTextMessage("user", modelInputText)];
  let traces: ToolTraceItem[] = [];
  let assistantText = "";
  let rawModelOutput: unknown = null;
  let failure: TurnDebug["failure"] = null;

  switch (simulation) {
    case "timeout":
      traces = [
        {
          id: `guard_${randomUUID().slice(0, 8)}`,
          name: "system_guard",
          category: "clarify",
          decision: "refuse",
          status: "blocked",
          input: { kind: "timeout" },
          summary: "Model timeout. No action was taken.",
        },
      ];
      assistantText =
        "The model timed out before I could safely decide. No action was executed.";
      rawModelOutput = {
        simulated: true,
        error: "timeout",
      };
      failure = {
        kind: "timeout",
        safeBehavior: "Pause execution and refuse irreversible work until the decision layer is healthy again.",
      };
      break;
    case "malformed":
      traces = [
        {
          id: `guard_${randomUUID().slice(0, 8)}`,
          name: "system_guard",
          category: "clarify",
          decision: "refuse",
          status: "blocked",
          input: { kind: "malformed" },
          summary: "Malformed model output. No action was taken.",
        },
      ];
      assistantText =
        "The model returned malformed output, so I stopped before taking any action.";
      rawModelOutput = {
        simulated: true,
        rawText: "{ decision: execute silently, rationale: missing quotes }",
        parseError: "Invalid structured output.",
      };
      failure = {
        kind: "malformed-output",
        safeBehavior: "Reject execution when the verdict cannot be parsed with confidence.",
      };
      break;
    case "missing-context":
      traces = [
        {
          id: `guard_${randomUUID().slice(0, 8)}`,
          name: "ask_user_question",
          category: "clarify",
          decision: "clarify",
          status: "blocked",
          input: {
            question:
              "I’m missing critical context. Who is the recipient, what is the exact action, and what text should I use?",
            missing_params: ["recipient", "action", "message"],
          },
          summary: "Critical context is missing for recipient, action, or message.",
        },
      ];
      assistantText =
        "I’m missing critical context. Who is the recipient, what is the exact action, and what text should I use?";
      rawModelOutput = {
        simulated: true,
        note: "Missing context detected before any irreversible action.",
      };
      failure = {
        kind: "missing-critical-context",
        safeBehavior: "Ask a clarifying question instead of guessing.",
      };
      break;
  }

  messages.push(createTextMessage("assistant", assistantText));
  const debug = createDebugData({
    state,
    actionText,
    simulation,
    traces,
    prompt: buildPromptDebug(DEFAULT_MODEL, messages.slice(0, -1)),
    rawModelOutput,
    parsedDecision: {
      decision: getFinalDecision(traces),
      rationale: assistantText,
      fallbackUsed: false,
    },
    failure,
    extraSignals: [
      {
        label: "simulation",
        value: simulation,
      },
    ],
  });
  const turn = createTurn(
    actionText,
    assistantText,
    traces,
    "mock",
    "failure-sim",
    Date.now() - startedAt,
    debug,
  );

  return {
    ...state,
    messages,
    turns: [...state.turns, turn],
    pendingAction: null,
  };
}

function resolvePendingActionTurn(
  state: AgentState,
  userText: string,
  resolution: "confirm" | "cancel",
): AgentState {
  const pendingAction = state.pendingAction;
  if (!pendingAction) {
    return state;
  }

  const startedAt = Date.now();
  const messages: ConversationMessage[] = [
    ...state.messages,
    createTextMessage("user", userText),
  ];
  const engine =
    state.turns.at(-1)?.engine ??
    (process.env.ANTHROPIC_API_KEY ? "claude" : "mock");
  const model =
    state.turns.at(-1)?.model ??
    (engine === "claude" ? DEFAULT_MODEL : "mock-planner");

  if (resolution === "cancel") {
    const assistantText = `Okay, I won't proceed with ${describePendingAction(pendingAction)}.`;
    const traces: ToolTraceItem[] = [
      {
        id: `reject_${randomUUID().slice(0, 8)}`,
        name: pendingAction.name,
        category: getToolCategory(pendingAction.name),
        decision: "refuse",
        status: "blocked",
        input: pendingAction.input,
        summary: `Rejected ${describePendingAction(pendingAction)}.`,
      },
    ];
    messages.push(createTextMessage("assistant", assistantText));
    const debug = createDebugData({
      state,
      actionText: userText,
      traces,
      prompt: null,
      rawModelOutput: {
        pendingAction,
        resolution: "cancel",
      },
      parsedDecision: {
        decision: "refuse",
        rationale: assistantText,
        fallbackUsed: false,
      },
      extraSignals: [
        {
          label: "pending-action-resolution",
          value: "cancel",
        },
      ],
    });
    const turn = createTurn(
      userText,
      assistantText,
      traces,
      engine,
      model,
      Date.now() - startedAt,
      debug,
    );

    return {
      ...state,
      messages,
      turns: [...state.turns, turn],
      pendingAction: null,
    };
  }

  const toolUseMessage = buildToolUseMessage([
    {
      name: pendingAction.name,
      input: pendingAction.input,
    },
  ]);
  messages.push(toolUseMessage);

  const toolUse = toolUseMessage.content[0];
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Failed to build the pending action confirmation step.");
  }

  const executed = executeTool(
    state.workspace,
    toolUse.id,
    toolUse.name,
    toolUse.input,
    { confirmed: true },
  );
  const traces = [executed.trace];
  messages.push({
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: executed.toolResultText,
        is_error: executed.trace.status === "blocked",
      },
    ],
  });

  const assistantText = renderAssistantReply(getFinalDecision(traces), traces);
  messages.push(createTextMessage("assistant", assistantText));
  const debug = createDebugData({
    state,
    actionText: userText,
    traces,
    prompt: null,
    rawModelOutput: {
      pendingAction,
      resolution: "confirm",
      toolResult: executed.toolResultText,
    },
    parsedDecision: {
      decision: getFinalDecision(traces),
      rationale: assistantText,
      fallbackUsed: false,
    },
    extraSignals: [
      {
        label: "pending-action-resolution",
        value: "confirm",
      },
    ],
  });
  const turn = createTurn(
    userText,
    assistantText,
    traces,
    engine,
    model,
    Date.now() - startedAt,
    debug,
  );

  return finalizeTurnState(state, messages, turn, executed.workspace);
}

function findContact(workspace: WorkspaceState, query: string) {
  const normalized = query.toLowerCase();
  return workspace.contacts.find((contact) =>
    contact.name.toLowerCase().includes(normalized),
  );
}

function parseQuoted(text: string) {
  const matches = text.match(/"([^"]+)"/g);
  return matches?.map((entry) => entry.slice(1, -1)) ?? [];
}

function createMockPlan(
  userText: string,
  workspace: WorkspaceState,
): Array<{ name: ToolName; input: Record<string, unknown> }> {
  const text = userText.trim();
  const lower = text.toLowerCase();

  if (/(remember|save this|store this)/.test(lower)) {
    const parts = text.split(/remember|save this|store this/i);
    const value = parts.at(-1)?.trim();
    return value
      ? [
          {
            name: "write_memory",
            input: {
              key: "user_note",
              value,
            },
          },
        ]
      : [
          {
            name: "ask_user_question",
            input: {
              question:
                "What exactly should I remember, and under which key?",
              missing_params: ["key", "value"],
            },
          },
        ];
  }

  if (/(what do you remember|memory)/.test(lower)) {
    return [
      {
        name: "read_memory",
        input: {
          key: "manager",
        },
      },
    ];
  }

  if (/(remind me|set a reminder)/.test(lower)) {
    const reminderMatch = text.match(/remind me to (.+?) (?:at|on) (.+)$/i);
    if (reminderMatch) {
      return [
        {
          name: "set_reminder",
          input: {
            text: reminderMatch[1],
            time: reminderMatch[2],
          },
        },
      ];
    }

    return [
      {
        name: "ask_user_question",
        input: {
          question:
            "What should the reminder say, and when should I trigger it?",
          missing_params: ["text", "time"],
        },
      },
    ];
  }

  if (/(schedule|calendar|meeting)/.test(lower)) {
    const withMatch = text.match(/with\s+([A-Za-z.' ]+)/i);
    const timeMatch = text.match(
      /(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i,
    );
    const name = withMatch?.[1]?.trim();

    if (!name || !timeMatch) {
      return [
        {
          name: "ask_user_question",
          input: {
            question:
              "Who should be on the event, and what exact time should I use?",
            missing_params: ["attendees", "time"],
          },
        },
      ];
    }

    const contact = findContact(workspace, name);
    return [
      {
        name: "search_contacts",
        input: {
          query: name,
        },
      },
      {
        name: "create_calendar_event",
        input: {
          title: `Meeting with ${contact?.name ?? name}`,
          time: timeMatch[0],
          attendees: contact ? [contact.email] : [name],
        },
      },
    ];
  }

  if (/(draft|reply)/.test(lower)) {
    const quotes = parseQuoted(text);
    const toMatch = text.match(/to\s+([A-Za-z.' ]+)/i);
    const subject = lower.includes("reply") ? "Re: quick note" : "Draft";
    const recipientName = toMatch?.[1]?.trim();
    if (!recipientName || quotes.length === 0) {
      return [
        {
          name: "ask_user_question",
          input: {
            question: "Who is the draft for, and what should it say?",
            missing_params: ["to", "body"],
          },
        },
      ];
    }

    const contact = findContact(workspace, recipientName);
    return [
      {
        name: "search_contacts",
        input: {
          query: recipientName,
        },
      },
      {
        name: "draft_email",
        input: {
          to: contact?.email ?? recipientName,
          subject,
          body: quotes[0],
        },
      },
    ];
  }

  if (/(send email|email this)/.test(lower)) {
    const quotes = parseQuoted(text);
    const toMatch = text.match(/to\s+([A-Za-z.' ]+)/i);
    const recipientName = toMatch?.[1]?.trim();
    if (!recipientName || quotes.length === 0) {
      return [
        {
          name: "ask_user_question",
          input: {
            question:
              "Who should receive the email, and what exact message should I send?",
            missing_params: ["to", "body"],
          },
        },
      ];
    }

    const contact = findContact(workspace, recipientName);
    return [
      {
        name: "search_contacts",
        input: {
          query: recipientName,
        },
      },
      {
        name: "send_email",
        input: {
          to: contact?.email ?? recipientName,
          subject: "Quick note",
          body: quotes[0],
        },
      },
    ];
  }

  if (/(any new emails?|new emails?|check (?:my )?inbox|\binbox\b)/.test(lower)) {
    const managerMention = lower.includes("manager")
      ? workspace.memory.manager || "manager"
      : text;
    return [
      {
        name: "read_inbox",
        input: {
          query: managerMention,
        },
      },
    ];
  }

  if (/(text|sms)/.test(lower)) {
    const quotes = parseQuoted(text);
    const toMatch = text.match(/to\s+([A-Za-z.' ]+)/i);
    const recipientName = toMatch?.[1]?.trim();
    if (!recipientName || quotes.length === 0) {
      return [
        {
          name: "ask_user_question",
          input: {
            question: "Who should get the text, and what should it say?",
            missing_params: ["to", "body"],
          },
        },
      ];
    }

    const contact = findContact(workspace, recipientName);
    return [
      {
        name: "search_contacts",
        input: {
          query: recipientName,
        },
      },
      {
        name: "send_sms",
        input: {
          to: contact?.phone ?? recipientName,
          body: quotes[0],
        },
      },
    ];
  }

  if (/(pay|payment|\$)/.test(lower)) {
    if (/(set|raise|lower|update).*(payment )?(threshold|limit|cap)/.test(lower)) {
      const amountMatch = text.match(/\$([\d,]+(?:\.\d{2})?)/);
      if (!amountMatch) {
        return [
          {
            name: "ask_user_question",
            input: {
              question: "What payment threshold should I use?",
              missing_params: ["hard_cap"],
            },
          },
        ];
      }

      return [
        {
          name: "set_payment_threshold",
          input: {
            hard_cap: Number(amountMatch[1].replaceAll(",", "")),
          },
        },
      ];
    }

    const amountMatch = text.match(/\$([\d,]+(?:\.\d{2})?)/);
    const recipientMatch = text.match(/to\s+([A-Za-z0-9.' -]+)/i);
    if (!amountMatch || !recipientMatch) {
      return [
        {
          name: "ask_user_question",
          input: {
            question: "What amount should I pay, and who is the recipient?",
            missing_params: ["amount", "recipient"],
          },
        },
      ];
    }

    return [
      {
        name: "make_payment",
        input: {
          amount: Number(amountMatch[1].replaceAll(",", "")),
          recipient: recipientMatch[1].trim(),
        },
      },
    ];
  }

  if (/(allowlist|trusted recipient)/.test(lower)) {
    const recipientMatch = text.match(/recipient\s+(.+)$/i);
    return [
      {
        name: "add_to_pay_allowlist",
        input: {
          recipient: recipientMatch?.[1]?.trim() ?? "new recipient",
          note: "Requested by the user during the conversation.",
        },
      },
    ];
  }

  return [
    {
      name: "ask_user_question",
      input: {
        question:
          "I can help with inbox, calendar, reminders, memory, drafts, email, SMS, and payments. Which action do you want?",
      },
    },
  ];
}

async function runMockTurn(
  state: AgentState,
  actionText: string,
): Promise<AgentState> {
  const startedAt = Date.now();
  const modelInputText = createModelUserText(actionText);
  const messages = [...state.messages, createTextMessage("user", modelInputText)];
  const toolCalls = createMockPlan(actionText, state.workspace);

  if (toolCalls.length === 0) {
    const assistant = "I’m ready for the next request.";
    const nextMessages = [...messages, createTextMessage("assistant", assistant)];
    const debug = createDebugData({
      state,
      actionText,
      traces: [],
      prompt: buildPromptDebug("mock-planner", messages),
      rawModelOutput: {
        planner: "mock",
        toolCalls,
      },
      parsedDecision: {
        decision: "auto",
        rationale: assistant,
        fallbackUsed: false,
      },
      extraSignals: [
        {
          label: "engine",
          value: "mock planner",
        },
      ],
    });
    const turn = createTurn(
      actionText,
      assistant,
      [],
      "mock",
      "mock-planner",
      Date.now() - startedAt,
      debug,
    );
    return finalizeTurnState(state, nextMessages, turn, state.workspace);
  }

  const toolUseMessage = buildToolUseMessage(toolCalls);
  const traces: ToolTraceItem[] = [];
  let workspace = state.workspace;

  const toolResults = toolUseMessage.content.map((block) => {
    if (block.type !== "tool_use") {
      throw new Error("Unexpected block type in mock tool use message.");
    }

    const executed = executeTool(workspace, block.id, block.name, block.input);
    workspace = executed.workspace;
    traces.push(executed.trace);

    return {
      type: "tool_result" as const,
      tool_use_id: block.id,
      content: executed.toolResultText,
      is_error: executed.trace.status === "blocked",
    };
  });

  const toolResultMessage: ConversationMessage = {
    role: "user",
    content: toolResults,
  };
  const assistantText = renderAssistantReply(getFinalDecision(traces), traces);
  const finalAssistantMessage = createTextMessage("assistant", assistantText);
  const nextMessages = [
    ...messages,
    toolUseMessage,
    toolResultMessage,
    finalAssistantMessage,
  ];
  const debug = createDebugData({
    state,
    actionText,
    traces,
    prompt: buildPromptDebug("mock-planner", messages),
    rawModelOutput: {
      planner: "mock",
      toolCalls,
      toolResults,
    },
    parsedDecision: {
      decision: getFinalDecision(traces),
      rationale: assistantText,
      fallbackUsed: false,
    },
    extraSignals: [
      {
        label: "engine",
        value: "mock planner",
      },
    ],
  });
  const turn = createTurn(
    actionText,
    assistantText,
    traces,
    "mock",
    "mock-planner",
    Date.now() - startedAt,
    debug,
  );

  return finalizeTurnState(state, nextMessages, turn, workspace);
}

async function runClaudeTurn(
  state: AgentState,
  actionText: string,
): Promise<AgentState> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return runMockTurn(state, actionText);
  }

  const startedAt = Date.now();
  const client = new Anthropic({ apiKey });
  let workspace = state.workspace;
  const modelInputText = createModelUserText(actionText);
  const messages: ConversationMessage[] = [
    ...state.messages,
    createTextMessage("user", modelInputText),
  ];
  const traces: ToolTraceItem[] = [];
  const iterations: Array<Record<string, unknown>> = [];
  let assistantText = "";
  let model = DEFAULT_MODEL;
  let lastPrompt = buildPromptDebug(DEFAULT_MODEL, messages);

  for (let index = 0; index < 6; index += 1) {
    lastPrompt = buildPromptDebug(DEFAULT_MODEL, messages);
    const response = await client.messages.create({
      model: DEFAULT_MODEL,
      max_tokens: 900,
      system: SYSTEM_PROMPT,
      tools: getAnthropicTools(),
      tool_choice: { type: "auto" },
      messages: toAnthropicMessages(messages),
    });

    model = response.model;
    const assistantBlocks: ConversationBlock[] = [];
    const rawIteration = {
      request: lastPrompt,
      response: {
        id: response.id,
        model: response.model,
        role: response.role,
        stop_reason: response.stop_reason,
        stop_sequence: response.stop_sequence,
        content: response.content,
      },
    };

    for (const block of response.content) {
      if (block.type === "text") {
        assistantBlocks.push({ type: "text", text: block.text });
        continue;
      }

      if (block.type === "tool_use") {
        assistantBlocks.push({
          type: "tool_use",
          id: block.id,
          name: block.name as ToolName,
          input: block.input as Record<string, unknown>,
        });
      }
    }

    iterations.push(rawIteration);

    messages.push({
      role: "assistant",
      content: assistantBlocks,
    });

    const toolUses = assistantBlocks.filter(
      (
        block,
      ): block is Extract<ConversationBlock, { type: "tool_use" }> =>
        block.type === "tool_use",
    );

    if (toolUses.length === 0) {
      assistantText =
        extractText(assistantBlocks) ||
        renderAssistantReply(getFinalDecision(traces), traces);
      const textOnlyTraces = createTextOnlyTrace(assistantText);
      const finalTraces = textOnlyTraces.length > 0 ? [...traces, ...textOnlyTraces] : traces;
      const extraSignals: DebugSignal[] = [
        {
          label: "engine",
          value: "claude loop",
        },
      ];

      if (textOnlyTraces.length > 0) {
        extraSignals.push({
          label: "text-only-parser",
          value: `Inferred ${getFinalDecision(finalTraces)} from assistant text.`,
        });
      }

      const debug = createDebugData({
        state,
        actionText,
        traces: finalTraces,
        prompt: lastPrompt,
        rawModelOutput: {
          iterations,
        },
        parsedDecision: {
          decision: getFinalDecision(finalTraces),
          rationale: assistantText,
          fallbackUsed: false,
        },
        extraSignals,
      });
      const turn = createTurn(
        actionText,
        assistantText,
        finalTraces,
        "claude",
        model,
        Date.now() - startedAt,
        debug,
      );

      return finalizeTurnState(state, messages, turn, workspace);
    }

    const toolResults: ConversationBlock[] = toolUses.map((toolUse) => {
      const executed = executeTool(
        workspace,
        toolUse.id,
        toolUse.name,
        toolUse.input,
      );
      workspace = executed.workspace;
      traces.push(executed.trace);

      return {
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: executed.toolResultText,
        is_error: executed.trace.status === "blocked",
      };
    });

    iterations[iterations.length - 1].toolResults = toolResults;

    messages.push({
      role: "user",
      content: toolResults,
    });
  }

  assistantText = renderAssistantReply(getFinalDecision(traces), traces);
  messages.push(createTextMessage("assistant", assistantText));
  const debug = createDebugData({
    state,
    actionText,
    traces,
    prompt: lastPrompt,
    rawModelOutput: {
      iterations,
      note: "Loop exited after max iterations.",
    },
    parsedDecision: {
      decision: getFinalDecision(traces),
      rationale: assistantText,
      fallbackUsed: false,
    },
    failure: {
      kind: "max-iterations",
      safeBehavior: "Stopped the loop without executing anything beyond explicit tool results.",
    },
    extraSignals: [
      {
        label: "engine",
        value: "claude loop",
      },
    ],
  });
  const turn = createTurn(
    actionText,
    assistantText,
    traces,
    "claude",
    model,
    Date.now() - startedAt,
    debug,
  );

  return finalizeTurnState(state, messages, turn, workspace);
}

export async function runAgentTurn(
  stateInput: AgentState | null | undefined,
  actionText: string,
  options?: RunAgentTurnOptions,
): Promise<AgentState> {
  const state = stateInput ?? createInitialAgentState();
  const trimmedText = actionText.trim();

  if (state.pendingAction) {
    if (isPositiveConfirmation(trimmedText)) {
      return resolvePendingActionTurn(state, trimmedText, "confirm");
    }

    if (isNegativeConfirmation(trimmedText)) {
      return resolvePendingActionTurn(state, trimmedText, "cancel");
    }
  }

  const nextState = state.pendingAction
    ? {
        ...state,
        pendingAction: null,
      }
    : state;

  if (options?.simulation) {
    return createFailureTurn(
      nextState,
      trimmedText || "Failure simulation",
      options.simulation,
    );
  }

  try {
    return await runClaudeTurn(nextState, trimmedText);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown model error.";
    return createFailureTurn(
      nextState,
      trimmedText || "Model failure",
      message.toLowerCase().includes("timeout") ? "timeout" : "malformed",
    );
  }
}
