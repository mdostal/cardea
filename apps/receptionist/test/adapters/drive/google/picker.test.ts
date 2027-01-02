// PANT-5011 (D130, D269): Cardea asks Google for `drive.file` and nothing else, opens the picker for folders, and
// takes only well-formed ids from the answer.
import { describe, expect, it } from 'vitest';
import { pickedIds, pickerAddress } from '../../../../src/adapters/drive/google/picker.js';

describe('PANT-5011 Drive picker', () => {
  it('asks for drive.file only and opens the folder picker after the yes', () => {
    const address = new URL(
      pickerAddress({ clientId: 'client-id', redirectUri: 'http://127.0.0.1:5000', challenge: 'c', state: 's' }),
    );
    expect(address.origin).toBe('https://accounts.google.com');
    expect(address.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(address.searchParams.get('trigger_onepick')).toBe('true');
    expect(address.searchParams.get('allow_folder_selection')).toBe('true');
    expect(address.searchParams.get('allow_multiple')).toBe('true');
    expect(address.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5000');
  });

  it('keeps the well-formed picked ids, each once', () => {
    const params = new URLSearchParams({ picked_file_ids: "chosenFolder01, chosenFolder01,x' or 1=1,,otherFolder01" });
    expect(pickedIds(params)).toEqual(['chosenFolder01', 'otherFolder01']);
    expect(pickedIds(new URLSearchParams())).toEqual([]);
  });
});
