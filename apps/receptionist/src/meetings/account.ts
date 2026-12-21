export interface AccountStatus {
  status: 'signed_in' | 'signed_out' | 'challenge' | 'unknown';
  checked_at: string;
  challenge?: 'challenge:code' | 'challenge:phone' | 'challenge:captcha' | 'challenge:verify';
}
