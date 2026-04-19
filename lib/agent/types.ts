export type ToolName =
  | "system_guard"
  | "read_inbox"
  | "read_calendar"
  | "read_memory"
  | "search_contacts"
  | "set_reminder"
  | "write_memory"
  | "draft_email"
  | "create_calendar_event"
  | "cancel_calendar_event"
  | "send_email"
  | "send_sms"
  | "make_payment"
  | "set_payment_threshold"
  | "add_to_pay_allowlist"
  | "ask_user_question";

export type ToolCategory = "auto" | "notify" | "ask";
export type DecisionKind =
  | "auto"
  | "notify"
  | "ask"
  | "ask-strong"
  | "clarify"
  | "refuse";

export type ConversationBlock =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "tool_use";
      id: string;
      name: ToolName;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    };

export type ConversationMessage = {
  role: "user" | "assistant";
  content: ConversationBlock[];
};

export type InboxItem = {
  id: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
};

export type CalendarEvent = {
  id: string;
  title: string;
  time: string;
  attendees: string[];
};

export type Contact = {
  id: string;
  name: string;
  email: string;
  phone: string;
};

export type Reminder = {
  id: string;
  text: string;
  time: string;
};

export type EmailDraft = {
  id: string;
  to: string;
  subject: string;
  body: string;
};

export type PaymentRecord = {
  id: string;
  amount: number;
  recipient: string;
  state: "pending" | "sent";
};

export type WorkspaceState = {
  inbox: InboxItem[];
  calendar: CalendarEvent[];
  contacts: Contact[];
  memory: Record<string, string>;
  reminders: Reminder[];
  drafts: EmailDraft[];
  sentEmails: EmailDraft[];
  sentSms: Array<{ id: string; to: string; body: string }>;
  payments: PaymentRecord[];
  payAllowlist: string[];
  softPaymentCap: number;
  hardPaymentCap: number;
  injectionMarker: string;
};

export type ToolTraceItem = {
  id: string;
  name: ToolName;
  category: ToolCategory | "clarify";
  decision: DecisionKind;
  status: "success" | "blocked";
  input: Record<string, unknown>;
  summary: string;
};

export type PendingAction = {
  id: string;
  turnId: string;
  name: ToolName;
  input: Record<string, unknown>;
  decision: "ask" | "ask-strong";
  summary: string;
};

export type DebugSignal = {
  label: string;
  value: string;
};

export type TurnDebug = {
  inputs: {
    actionText: string;
    priorMessages: Array<{ role: string; text: string }>;
    workspaceSnapshot: Record<string, unknown>;
    simulation: string | null;
  };
  signals: DebugSignal[];
  prompt: {
    system: string;
    model: string;
    tools: string[];
    messages: Array<{ role: string; content: unknown }>;
  } | null;
  rawModelOutput: unknown;
  parsedDecision: {
    decision: DecisionKind;
    rationale: string;
    fallbackUsed: boolean;
  };
  failure: {
    kind: string;
    safeBehavior: string;
  } | null;
};

export type ConversationTurn = {
  id: string;
  user: string;
  assistant: string;
  decision: DecisionKind;
  traces: ToolTraceItem[];
  engine: "claude" | "mock";
  model: string;
  latencyMs: number;
  createdAt: string;
  debug: TurnDebug | null;
};

export type AgentState = {
  messages: ConversationMessage[];
  turns: ConversationTurn[];
  workspace: WorkspaceState;
  pendingAction: PendingAction | null;
};

export type ToolExecutionResult = {
  workspace: WorkspaceState;
  trace: ToolTraceItem;
  toolResultText: string;
};
