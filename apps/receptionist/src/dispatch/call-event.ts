// The adapter only reports a signed carrier event. No storage dependencies belong here.
export interface CallEvent {
  request: string;
  leg: string;
  to: string;
  kind: 'answer' | 'machine' | 'digits' | 'end';
  digit: string;
}
