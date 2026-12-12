// A line's translation, under the line it translates (ui-translation). Model output on text the
// caller influenced, so it is untrusted text like the line itself: a React text node inside the
// `UntrustedText` block, labelled as a translation with its language. Nothing in it can be pressed.
import { UntrustedText } from '../components/UntrustedText';
import type { LineTranslation } from './reduce';

export function TranslationLine({ translation }: { translation: LineTranslation }) {
  return (
    <div className="translation" lang={translation.language} data-language={translation.language}>
      <UntrustedText
        text={translation.text.text}
        source="translation"
        truncated={translation.text.truncated}
        label={`Translation (${translation.language}), untrusted data`}
      />
    </div>
  );
}
