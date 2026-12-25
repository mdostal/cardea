// The common English words of layer 3 (s23-private-index): a word on this list never blocks a lesson on its own, even
// when the install stored it ("please" does not block, "Halvorsen" does). It exempts single words only; runs of words
// and numbers never use it. Fixed and shipped with the checker, English only (grill G7). The placeholder words are on
// it, so a placeholder's name is never a private word.

const COMMON_WORDS: ReadonlySet<string> = new Set([
  'a', 'about', 'above', 'across', 'act', 'action', 'add', 'after', 'again', 'against', 'age', 'ago', 'agree',
  'ahead', 'air', 'all', 'allow', 'almost', 'alone', 'along', 'already', 'also', 'although', 'always', 'am', 'among',
  'an', 'and', 'another', 'answer', 'any', 'anyone', 'anything', 'anyway', 'anywhere', 'appear', 'apply', 'are',
  'area', 'aren', 'around', 'arrive', 'as', 'ask', 'asked', 'asking', 'assistant', 'at', 'available', 'away', 'back',
  'bad', 'be', 'became', 'because', 'become', 'been', 'before', 'began', 'begin', 'behind', 'being', 'believe',
  'below', 'best', 'better', 'between', 'big', 'bit', 'both', 'bring', 'brought', 'busy', 'but', 'buy', 'by', 'call',
  'called', 'caller', 'callers', 'calling', 'calls', 'came', 'can', 'cannot', 'cant', 'care', 'careful', 'carry',
  'case', 'cause', 'certain', 'chance', 'change', 'check', 'child', 'children', 'choose', 'clear', 'clearly', 'close',
  'come', 'comes', 'coming', 'common', 'company', 'complete', 'confirm', 'consider', 'continue', 'could', 'couldn',
  'course', 'cover', 'current', 'd', 'date', 'day', 'days', 'deal', 'decide', 'detail', 'details', 'did', 'didn',
  'different', 'direct', 'do', 'does', 'doesn', 'doing', 'don', 'done', 'door', 'down', 'during', 'each', 'early',
  'easy', 'eight', 'either', 'else', 'end', 'ending', 'enough', 'even', 'evening', 'ever', 'every', 'everyone',
  'everything', 'exactly', 'example', 'except', 'expect', 'explain', 'face', 'fact', 'fair', 'far', 'fast', 'feel',
  'few', 'find', 'fine', 'first', 'five', 'follow', 'following', 'for', 'form', 'forward', 'found', 'four', 'free',
  'friend', 'from', 'front', 'full', 'further', 'gave', 'get', 'gets', 'getting', 'give', 'given', 'gives', 'giving',
  'glad', 'go', 'goes', 'going', 'gone', 'good', 'goodbye', 'got', 'great', 'group', 'guest', 'had', 'half', 'hand',
  'happen', 'happy', 'hard', 'has', 'hasn', 'have', 'haven', 'having', 'he', 'hear', 'heard', 'hello', 'help',
  'helps', 'her', 'here', 'hers', 'herself', 'hi', 'high', 'him', 'himself', 'his', 'hold', 'home', 'hope', 'hour',
  'hours', 'how', 'however', 'i', 'idea', 'if', 'important', 'in', 'include', 'inside', 'instead', 'interest', 'into',
  'is', 'isn', 'issue', 'it', 'its', 'itself', 'just', 'keep', 'keeps', 'kind', 'knew', 'know', 'known', 'large',
  'last', 'late', 'later', 'least', 'leave', 'left', 'less', 'let', 'lets', 'like', 'likely', 'line', 'list',
  'listen', 'little', 'live', 'll', 'long', 'look', 'looking', 'lot', 'low', 'm', 'made', 'main', 'make', 'makes',
  'making', 'many', 'matter', 'may', 'maybe', 'me', 'mean', 'meet', 'meeting', 'meetings', 'message', 'messages',
  'might', 'mind', 'minute', 'minutes', 'miss', 'moment', 'more', 'morning', 'most', 'move', 'much', 'must', 'my',
  'myself', 'name', 'need', 'needs', 'never', 'new', 'next', 'nice', 'night', 'nine', 'no', 'nobody', 'none', 'nor',
  'not', 'note', 'nothing', 'now', 'number', 'of', 'off', 'offer', 'offered', 'offers', 'often', 'oh', 'ok', 'okay',
  'old', 'on', 'once', 'one', 'only', 'open', 'operator', 'or', 'order', 'other', 'others', 'our', 'ours', 'out',
  'over', 'own', 'part', 'party', 'pass', 'past', 'people', 'perhaps', 'person', 'phone', 'pick', 'place', 'plan',
  'please', 'point', 'possible', 'prefer', 'probably', 'problem', 'put', 'question', 'questions', 'quick', 'quickly',
  'quite', 'rather', 're', 'reach', 'read', 'ready', 'real', 'really', 'reason', 'receive', 'remember', 'reply',
  'request', 'right', 'room', 's', 'said', 'same', 'say', 'saying', 'says', 'second', 'see', 'seem', 'seen', 'send',
  'sentence', 'set', 'seven', 'several', 'shall', 'she', 'short', 'should', 'show', 'side', 'simple', 'since', 'sir',
  'six', 'small', 'so', 'some', 'someone', 'something', 'sometimes', 'soon', 'sorry', 'speak', 'start', 'state',
  'stay', 'step', 'still', 'stop', 'sure', 't', 'take', 'taken', 'takes', 'taking', 'talk', 'talking', 'team', 'tell',
  'ten', 'than', 'thank', 'thanks', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these',
  'they', 'thing', 'things', 'think', 'this', 'those', 'though', 'thought', 'three', 'through', 'time', 'times', 'to',
  'today', 'together', 'told', 'tomorrow', 'too', 'took', 'top', 'towards', 'true', 'try', 'trying', 'turn', 'two',
  'under', 'understand', 'until', 'up', 'upon', 'us', 'use', 'used', 'usual', 'usually', 've', 'very', 'visit',
  'voice', 'wait', 'want', 'wanted', 'wants', 'was', 'wasn', 'way', 'we', 'week', 'weeks', 'welcome', 'well', 'went',
  'were', 'weren', 'what', 'whatever', 'when', 'where', 'whether', 'which', 'while', 'who', 'whole', 'whom', 'whose',
  'why', 'will', 'wish', 'with', 'within', 'without', 'won', 'word', 'words', 'work', 'would', 'wouldn', 'write',
  'wrong', 'yes', 'yet', 'you', 'your', 'yours', 'yourself', 'zero',
]);

/** True when `word` (already folded: lower case, no accents) is a common English word. */
export function isCommonWord(word: string): boolean {
  return COMMON_WORDS.has(word);
}
