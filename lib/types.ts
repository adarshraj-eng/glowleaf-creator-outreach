// Shared types for the Glowleaf creator-outreach engine.

export type Creator = {
  creator_id: string;
  name: string;
  email: string;
  niche: string;
  standard_fee: number;
  max_fee: number;
};

export type Invitation = {
  invite_id: string;
  creator_id: string;
  campaign: string;
  deliverables: string;
  post_deadline: string;
  manager_email: string;
};

export type Roster = { creators: Creator[]; invitations: Invitation[] };

export type IssueSeverity = "error" | "warning";
export type Issue = {
  severity: IssueSeverity;
  sheet?: string;
  row?: number;
  field?: string;
  message: string;
};

export type Status = "PENDING" | "CONFIRMED" | "DECLINED" | "NO_RESPONSE" | "ESCALATED";
export type Phase = "INVITED" | "CLARIFYING" | "COUNTERED" | "DONE";

export type MessageKind =
  | "invite"
  | "reminder"
  | "clarify"
  | "counter"
  | "confirm"
  | "polite_no"
  | "hold"
  | "escalation"
  | "summary"
  | "roster_error"
  | "inbound";

export type Message = {
  id: number;
  direction: "out" | "in";
  kind: MessageKind;
  to?: string;
  from?: string;
  subject: string;
  body: string;
  at_minute: number;
  invite_id?: string;
  audience: "creator" | "manager";
  /** Real delivery through the connected Gmail, only when the campaign has real_email on (see lib/mailer.ts). */
  delivery?: { status: "sent" | "failed" | "skipped" | "unknown"; id?: string; thread_id?: string; error?: string };
};

export type Thread = {
  invite: Invitation;
  creator: Creator;
  status: Status;
  phase: Phase;
  /** The fee we are currently offering. Never above creator.max_fee. */
  standing_fee: number;
  /** Final agreed fee, only set when status is CONFIRMED. */
  fee: number | null;
  clarifications: number;
  reminders: number;
  max_counter_sent: boolean;
  opted_out: boolean;
  last_outbound_at: number;
  reason: string | null;
  escalation_topics: string[];
  resolved_at: number | null;
  /** What we understood from the creator's latest reply (shown in the dashboard). */
  last_note: string | null;
};

export type CampaignOptions = {
  /** Minutes of silence before the single reminder. */
  reminder_after_minutes: number;
  /** Minutes of silence after the reminder before marking NO_RESPONSE. */
  final_wait_minutes: number;
  /** Hard stop: everything still open is closed at this minute (owner expects <= 2h). */
  window_minutes: number;
  /** Also send emails for real from the connected Gmail (opt-in behind a passcode; never for /api/run). */
  real_email?: boolean;
};

export type Campaign = {
  id: string;
  created_at_ms: number;
  /** Minutes added to real elapsed time (used by fast-forward / tests). */
  skew_minutes: number;
  options: CampaignOptions;
  status: "RUNNING" | "COMPLETE" | "REJECTED";
  threads: Thread[];
  messages: Message[];
  warnings: Issue[];
  /** Blocking problems found in the roster (only set when status is REJECTED). */
  errors: Issue[];
  summary_sent: boolean;
  next_message_id: number;
  /** Gmail message ids already read back into the campaign (real-email campaigns only). */
  gmail_seen?: string[];
};

export type Understanding = {
  intent: "accept" | "decline" | "counter" | "opt_out" | "unclear" | "auto_reply";
  /** The creator pushes for a higher fee without naming one ("too low", "can you do better?"). */
  wants_more?: boolean;
  /** The fee the creator is asking for, if we could find one. */
  asked_fee: number | null;
  /** Topics the brief does not cover (exclusivity, ad usage rights, ...). */
  topics: string[];
  /** Short human-readable reason, shown in the dashboard. */
  note: string;
};

export const DEFAULT_OPTIONS: CampaignOptions = {
  reminder_after_minutes: 45,
  final_wait_minutes: 45,
  window_minutes: 120,
};
