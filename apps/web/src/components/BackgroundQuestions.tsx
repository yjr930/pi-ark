import { MessageCircleQuestion } from "lucide-react";
import type { QuestionAnswer, QuestionGroupState } from "../types";
import { QuestionCard } from "./QuestionCard";

/** Open background questions live above the composer instead of inside the conversation. */
export function BackgroundQuestions({ groups, busyId, onAnswer, onDismiss }: { groups: QuestionGroupState[]; busyId?: string; onAnswer: (toolCallId: string, answers: QuestionAnswer[]) => void; onDismiss: (toolCallId: string) => void }) {
  if (groups.length === 0) return null;
  return <section className="composer-questions" aria-label="Open questions">
    <div className="composer-questions-head">
      <div><MessageCircleQuestion size={14} /><strong>Questions</strong><span>{groups.length === 1 ? "1 open" : `${groups.length} open`}</span></div>
      <button type="button" className="questions-close-all" disabled={Boolean(busyId)} onClick={() => groups.forEach((group) => onDismiss(group.toolCallId))}>Close all</button>
    </div>
    <div className="composer-question-list">
      {groups.map((group) => <QuestionCard key={group.toolCallId} group={group} busy={busyId === group.toolCallId} submitLabel="Send answer" dismissLabel="Close" onSubmit={(answers) => onAnswer(group.toolCallId, answers)} onDismiss={() => onDismiss(group.toolCallId)} onClose={() => onDismiss(group.toolCallId)} />)}
    </div>
  </section>;
}
