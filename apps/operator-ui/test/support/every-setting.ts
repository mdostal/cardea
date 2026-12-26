// "Every setting" is a page of its own inside Settings (PANT-3612); tests that read a row wait for it first.
import { waitFor } from '@testing-library/react';

export async function openEverySetting(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    if (!container.querySelector('.every-setting')) throw new Error('the settings are not shown yet');
  });
}
