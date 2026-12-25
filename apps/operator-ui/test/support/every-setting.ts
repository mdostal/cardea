// "Every setting" draws its rows only once it is opened (PANT-3425); tests that read a row open it first.
import { act, waitFor } from '@testing-library/react';

export async function openEverySetting(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    if (!container.querySelector('.every-setting')) throw new Error('the settings are not shown yet');
  });
  const details = container.querySelector('.every-setting') as HTMLDetailsElement;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
}
