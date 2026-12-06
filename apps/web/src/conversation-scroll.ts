/**
 * Bottom gap, in pixels, that still counts as reading the newest output of the conversation.
 * The chat view and the saved navigation position share this value, so both decide "follow new output" the same way.
 */
export const STICK_TO_BOTTOM_THRESHOLD_PX = 24;

/** Vertical space between the newest output and the bottom edge of the visible message list. */
export function conversationBottomGap(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

/** True while the message list is close enough to the bottom that new output should move the view. */
export function conversationSticksToBottom(element: HTMLElement): boolean {
  return conversationBottomGap(element) <= STICK_TO_BOTTOM_THRESHOLD_PX;
}
