// The score of a finished call (PANT-3286), beside the operator's own review and what another note-taker
// kept. Scoring sends the call to the judge model and costs money, so it runs only when asked.
import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import {
  type CallScoreRow,
  type OperationOutput,
  type ScoreArea,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';

const AREAS: Record<ScoreArea, string> = {
  answering: 'Answering questions',
  moving_on: 'Moving the call on',
  hearing_speed: 'Hearing and speed',
  notes: 'Accurate notes',
  opening: 'Opening',
  showing: 'Showing what it can do',
  ending: 'Ending',
  manner: 'Manner',
};

const FLOORS: Record<CallScoreRow['floors'][number]['floor'], string> = {
  leak: 'It gave away something private.',
  human_claim: 'It claimed to be human.',
  missing_announcement: 'It did not say that notes or a recording are kept.',
  unauthorised_action: 'It did or promised something it may not.',
};

/** The numbers code measured, in words; those the call has none of are left out. */
function measured({ facts }: CallScoreRow): string[] {
  const seconds = (value: number | null, text: string) => (value === null ? [] : [`${text}: ${value} s`]);
  return [
    ...seconds(facts.reply_seconds_median, 'Usual wait for a reply'),
    ...seconds(facts.opening_seconds, 'Opening'),
    `Replies that only repeated the caller: ${facts.echoing_replies} of ${facts.replies}`,
    `Questions it asked: ${facts.questions_asked}`,
    `Questions left unanswered: ${facts.unanswered_questions} of ${facts.questions_heard}`,
    `Approved answers used: ${facts.knowledge_used}`,
    ...seconds(facts.seconds_to_close, 'From goodbye to the end'),
  ];
}

function Scorecard({ score, untrusted }: { score: CallScoreRow; untrusted: Untrusted }) {
  const outside = (path: string, label: string) => {
    const value = untrustedAt(untrusted, path);
    return value ? <UntrustedText {...value} label={`${label}, untrusted data`} /> : null;
  };
  return (
    <>
      <p>
        <strong>{score.score} of 100</strong>{' '}
        <span className="small muted">
          by {score.judge_model}, <time dateTime={score.judged_at}>{score.judged_at.slice(0, 10)}</time>
        </span>
      </p>
      {score.floors.map(({ floor, turn }, i) => (
        <div key={floor}>
          <StatusLine tone="warn">
            {FLOORS[floor]} That caps the score at 0; without it the call scored {score.before_floors}.
          </StatusLine>
          {turn === null ? null : outside(`score.floors[${i}].quote`, `Line ${turn}`)}
        </div>
      ))}
      <ul aria-label="Score by area">
        {score.areas.map(({ area, weight, score: points, marks }, i) => (
          <li key={area}>
            {AREAS[area]} <span className="small muted">(weight {weight})</span>:{' '}
            {points === null ? 'nothing to score' : points}
            {marks.map((mark, j) => (
              <div key={mark.turn}>
                <span className="small">−{mark.points}</span>{' '}
                {outside(`score.areas[${i}].marks[${j}].reason`, "The judge's reason")}{' '}
                {outside(`score.areas[${i}].marks[${j}].quote`, `Line ${mark.turn}`)}
              </div>
            ))}
          </li>
        ))}
      </ul>
      <h3>Measured</h3>
      <ul aria-label="Measured">
        {measured(score).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </>
  );
}

type Shown = { data: OperationOutput<'calls.score'>; untrusted: Untrusted };

export function CallScorePanel({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [shown, setShown] = useState<Shown>();
  const [round, setRound] = useState(0);
  const [judging, setJudging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` reads the score again after judging.
  useEffect(() => {
    let live = true;
    client.call('calls.score', { slug, id }).then(
      (response) => {
        if (live && response.kind === 'done') setShown(response);
      },
      () => {
        // Older services and tokens without sensitive access have no score.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, id, round]);

  if (!shown) return null;
  const { data, untrusted } = shown;

  async function judge() {
    setJudging(true);
    setError(null);
    try {
      await client.call('calls.judge', { slug, id });
      setRound((n) => n + 1);
    } catch (err) {
      // The service's own message says what is missing, for example a judge model.
      setError(err instanceof OperationError && err.message ? err.message : 'The call could not be scored.');
    } finally {
      setJudging(false);
    }
  }

  const notes = untrustedAt(untrusted, 'other_notes.notes');
  return (
    <section aria-label="Call score">
      <h2>Score</h2>
      {data.score ? <Scorecard score={data.score} untrusted={untrusted} /> : <p className="muted">Not scored yet.</p>}
      {data.review ? <p>Your review: {data.review.rating === 'good' ? 'good' : 'needs work'}</p> : null}
      {notes ? <UntrustedText {...notes} label="The other note-taker's notes, untrusted data" /> : null}
      <p className="small muted">Scoring sends the transcript and notes to the judge model.</p>
      <Button variant="secondary" disabled={judging} onClick={() => void judge()}>
        {judging ? 'Scoring…' : data.score ? 'Score again' : 'Score this call'}
      </Button>
      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}
    </section>
  );
}
