// Cardea's own spoken lines on the start page (PANT-3527), through the browser's speech. Only ever called from a
// press: nothing plays before one, and a page without speech shows the same lines as text and stays silent.
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

export function speak(text: string) {
  if (!canSpeak() || text.trim() === '') return;
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

export function hush() {
  if (canSpeak()) window.speechSynthesis.cancel();
}
