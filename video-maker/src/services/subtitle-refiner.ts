import OpenAI from 'openai';
import { SubtitleWord } from '../config/schema';
import { Logger } from '../utils/logger';

function getClient(): OpenAI {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is required for subtitle refinement.');
  }
  return new OpenAI({ apiKey });
}

/**
 * Refines basic-preset subtitles: fixes punctuation and capitalization.
 * Timestamps and word count are preserved.
 * When `scenarioText` is provided, the AI uses it to fix speech recognition errors.
 */
export async function refineBasicSubtitles(words: SubtitleWord[], scenarioText?: string): Promise<SubtitleWord[]> {
  if (words.length === 0) return words;

  const client = getClient();
  const wordTexts = words.map((w) => w.word);

  Logger.info('  Refining subtitle text with AI (basic)...');

  const userPayload: Record<string, unknown> = { words: wordTexts };
  if (scenarioText) {
    userPayload.scenario = scenarioText;
  }

  const response = await client.chat.completions.create({
    model: 'gpt-5-mini',
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: scenarioText ? BASIC_SYSTEM_PROMPT_WITH_SCENARIO : BASIC_SYSTEM_PROMPT,
      },
      {
        role: 'user',
        content: JSON.stringify(userPayload),
      },
    ],
  });

  const content = response.choices[0]?.message?.content;
  if (!content) return words;

  try {
    const parsed = JSON.parse(content);
    const refined = parsed.words as string[];

    if (!Array.isArray(refined)) {
      Logger.warn('  AI returned invalid format — skipping');
      return words;
    }

    if (refined.length !== words.length) {
      Logger.info(`  AI returned ${refined.length} words instead of ${words.length} — applying best-effort`);
    }

    return words.map((w, i) => ({
      ...w,
      word: i < refined.length ? (refined[i] ?? '') : '',
    }));
  } catch {
    Logger.warn('  Failed to parse AI refinement response — skipping');
    return words;
  }
}

export interface CustomRefineOptions {
  videoWidth: number;
  subtitleWidthPct: number;
  defaultFontSize: number;
}

export interface ScreenLine {
  words: string[];
  accent: false | 'cursive' | 'color' | 'both';
}

export interface ScreenGroup {
  lines: ScreenLine[];
}

export interface CustomRefineResult {
  screens: ScreenGroup[];
  wordCount: number;
}

/**
 * Refines custom-preset subtitles: fixes text AND groups words into screens/lines.
 * AI focuses on visual grouping and accent marking. Font sizes are computed programmatically.
 */
export async function refineCustomSubtitles(
  words: SubtitleWord[],
  options: CustomRefineOptions,
  scenarioText?: string,
): Promise<CustomRefineResult> {
  if (words.length === 0) return { screens: [], wordCount: 0 };

  const client = getClient();
  const wordTexts = words.map((w) => w.word);

  Logger.info('  Refining subtitle layout with AI (custom)...');

  const systemPrompt = buildCustomSystemPrompt(words.length, scenarioText);

  const userPayload: Record<string, unknown> = { words: wordTexts };
  if (scenarioText) {
    userPayload.scenario = scenarioText;
  }

  const response = await client.chat.completions.create({
    model: 'gpt-5.2',
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: systemPrompt,
      },
      {
        role: 'user',
        content: JSON.stringify(userPayload),
      },
    ],
  });

  const content = response.choices[0]?.message?.content;
  if (!content) return { screens: [], wordCount: 0 };

  try {
    const parsed = JSON.parse(content);
    const screens = parsed.screens as ScreenGroup[];

    if (!Array.isArray(screens)) {
      Logger.warn('  AI returned invalid format — skipping');
      return { screens: [], wordCount: 0 };
    }

    let totalWords = 0;
    for (const screen of screens) {
      for (const line of screen.lines) {
        totalWords += line.words.length;
      }
    }

    Logger.info(`  Pass 1 result (${totalWords} words, ${screens.length} screens):`);
    logScreens(screens);

    // Pass 2: review and fix issues
    const reviewed = await reviewCustomLayout(client, screens, words.length, 2);
    const pass2Screens = reviewed.length > 0 ? reviewed : screens;

    // Pass 3: second review pass
    const reviewed2 = await reviewCustomLayout(client, pass2Screens, words.length, 3);
    const finalScreens = reviewed2.length > 0 ? reviewed2 : pass2Screens;

    const fixed = enforceSentenceScreenBreaks(finalScreens);

    let fixedTotal = 0;
    for (const scr of fixed) {
      for (const ln of scr.lines) fixedTotal += ln.words.length;
    }

    Logger.info(`  Final layout (${fixedTotal} words, ${fixed.length} screens):`);
    logScreens(fixed);

    if (fixedTotal !== words.length) {
      Logger.info(`  AI returned ${fixedTotal} words instead of ${words.length} — applying best-effort`);
    }

    return { screens: fixed, wordCount: fixedTotal };
  } catch {
    Logger.warn('  Failed to parse AI refinement response — skipping');
    return { screens: [], wordCount: 0 };
  }
}

const BASIC_SYSTEM_PROMPT = `You are a subtitle text corrector for Russian-language video subtitles. You receive a JSON array of words from speech-to-text.

Your task:
1. Add question marks (?) at the end of interrogative sentences. Attach the ? to the last word of the question.
2. Capitalize the first word of each new sentence.
3. Do NOT add periods or other punctuation at the end of declarative sentences — this is for video subtitles, not prose.
4. Shorten unit/currency words ONLY when they directly follow a specific number. Examples:
   - "200 миллионов" → "200 млн"  BUT  "теряет миллионы" → stays as is (no number before it)
   - "5 миллиардов" → "5 млрд"  BUT  "миллиарды людей" → stays as is
   - "10 тысяч" → "10 тыс"  BUT  "тысячи раз" → stays as is
   - процентов/процента → %  (attach to the previous number word, only after a number)
   - долларов/доллара → $  (prepend to the previous number word, e.g. "200" "долларов" → "$200" "")
   - рублей/рубля → ₽  (attach to the previous number word, only after a number)
   - килограммов → кг, километров → км, etc. (only after a number)
   When a word is replaced by a symbol attached to another word, return an empty string "" for the removed word — do NOT drop it.
5. Do NOT change the meaning or order of words.
6. Do NOT merge or split words. Return EXACTLY the same number of elements.

Return JSON: { "words": ["word1", "word2", ...] }
You MUST return EXACTLY the same number of words as the input.`;

const BASIC_SYSTEM_PROMPT_WITH_SCENARIO = `You are a subtitle text corrector for Russian-language video subtitles. You receive a JSON object with:
- "words": array of words from speech-to-text (may contain recognition errors)
- "scenario": the original script text that the speaker was reading

Your task:
1. The recognized words are the PRIMARY source of truth — they represent what was actually spoken. The scenario is only a REFERENCE for fixing obvious misspellings. ONLY replace a word if it is clearly a recognition error (sounds very similar but misspelled, e.g. "додо" → "Додо", "пицца" → "пицца"). NEVER replace words just because the scenario says something different — the speaker may have rephrased, skipped words, or added new ones. If in doubt, KEEP the recognized word. NEVER add, remove, or reorder words — the word count must stay EXACTLY the same.
2. Add question marks (?) at the end of interrogative sentences. Attach the ? to the last word of the question.
3. Capitalize the first word of each new sentence.
4. Do NOT add periods or other punctuation at the end of declarative sentences — this is for video subtitles, not prose.
5. Shorten unit/currency words ONLY when they directly follow a specific number. Examples:
   - "200 миллионов" → "200 млн"  BUT  "теряет миллионы" → stays as is (no number before it)
   - "5 миллиардов" → "5 млрд"  BUT  "миллиарды людей" → stays as is
   - "10 тысяч" → "10 тыс"  BUT  "тысячи раз" → stays as is
   - процентов/процента → %  (attach to the previous number word, only after a number)
   - долларов/доллара → $  (prepend to the previous number word, e.g. "200" "долларов" → "$200" "")
   - рублей/рубля → ₽  (attach to the previous number word, only after a number)
   - килограммов → кг, километров → км, etc. (only after a number)
   When a word is replaced by a symbol attached to another word, return an empty string "" for the removed word — do NOT drop it.
6. Do NOT change the meaning or order of words.
7. Do NOT merge or split words. Return EXACTLY the same number of elements.

Return JSON: { "words": ["word1", "word2", ...] }
You MUST return EXACTLY the same number of words as the input.`;

function buildCustomSystemPrompt(wordCount: number, scenarioText?: string): string {
  const scenarioBlock = scenarioText
    ? `

## 0. FIX RECOGNITION ERRORS
You also receive a "scenario" field — the original script the speaker was reading. The recognized words are the PRIMARY source of truth. The scenario is ONLY a reference for fixing obvious misspellings (e.g. wrong letter in a proper noun). NEVER replace words just because the scenario says something different — the speaker often rephrases, skips words, or adds new ones. If in doubt, KEEP the recognized word. NEVER add, remove, or reorder words.
`
    : '';

  return `You are a subtitle layout designer for short-form vertical video (Instagram Reels / TikTok). The subtitles are in Russian.

You receive a JSON object with "words" (sequential array from speech-to-text)${scenarioText ? ' and "scenario" (the original script)' : ''}. Your job is to fix the text AND group words into visually appealing screens.
${scenarioBlock}
## 1. FIX TEXT
- Add ? at the end of questions (attach to the last word)
- Capitalize the first word of each sentence
- Do NOT add periods at end of sentences
- Shorten unit/currency words ONLY when they directly follow a number: "200 миллионов" → "200 млн", but "теряет миллионы" stays as is. Same for млрд, тыс, $, ₽, %, кг, км, etc.
  - When a word is replaced by a symbol attached to another word, return "" for the removed slot
- Do NOT merge or split words. Return EXACTLY ${wordCount} words total across all screens

## 2. GROUP WORDS INTO SCREENS AND LINES
Think visually. Imagine the subtitle area on a vertical phone screen. You are arranging words so they look beautiful and readable.

Rules:
- Each screen MUST have at least 3 words total (across all its lines). NEVER create a screen with only 1 word. 2 words is acceptable only if absolutely unavoidable.
- Each screen should ideally have 2 or 3 lines. 4 lines are acceptable when needed to avoid cramming long words on one line — better to add an extra line than to have a cramped, hard-to-read line. NEVER 5+ lines. A single-line screen is ONLY acceptable as a rare exception — when you need to close out a sentence with its last 2-3 words before starting a new sentence on the next screen.
- Each line contains 1-3 words. Fewer words = more visual impact (larger font will be used automatically).
- NEVER put a short preposition, conjunction, or particle alone on a line (e.g. "от", "в", "и", "на", "за", "но", "а", "к", "—"). Always pair it with the next or previous word. "от Додо" is OK, but "от" alone on a line is NOT.
- Avoid putting multiple long words (6+ characters each) on a single line. If a line has 2-3 long words, split them across separate lines. Long words on one line look cramped and hard to read. Example: "собакой занимались волонтеры" should be split into 2 lines like "собакой" / "занимались волонтеры" or "собакой занимались" / "волонтеры".
- Break lines at natural phrase boundaries. Keep logical units together (e.g., "Додо Пицца" on one line, not split).
- New sentences SHOULD start a new screen. But if the remaining words of the current sentence would leave a screen with fewer than 3 words, keep them on the previous screen and start the new sentence on the next screen.
- Use punctuation as a guide for screen breaks. Where a comma, dash, or any punctuation mark appears (or logically should appear), that is a natural boundary for a new screen. Example: "отказываться от Додо Пиццы, некоторые..." — the comma after "Пиццы" means "Додо Пиццы" belongs on the SAME screen, and "некоторые..." starts a NEW screen. Keep logical clauses together within one screen.
- Similarly, keep tightly bound word groups together on the same screen and line. "Додо Пиццы" is one logical unit — never split it across screens. Think about which words form a single phrase or clause.
- Screen breaks should reflect natural speech pauses. Read the text aloud in your mind — where you would naturally pause or take a breath, that's where a new screen should start. Subtitles mirror spoken rhythm, not written grammar.
- Keep the flow: the audience reads top to bottom, screen by screen.

## 3. MARK ACCENT LINES (SPARINGLY)
Some lines can be visually highlighted. Use accents sparingly — about 1 accent per 8-12 normal lines.
- "cursive" — a decorative handwritten font will be used. Best for short emotional phrases (1-2 words).
- "color" — warm yellow highlight (#fffda3). Good for key terms or emphasis.
- "both" — cursive + color together.
- false — normal style (default).

## OUTPUT FORMAT
Return JSON:
{
  "screens": [
    {
      "lines": [
        { "words": ["Додо", "Пицца"], "accent": false },
        { "words": ["уволила"], "accent": "cursive" },
        { "words": ["курьера"], "accent": false }
      ]
    },
    {
      "lines": [
        { "words": ["За", "кусок"], "accent": false },
        { "words": ["ткани"], "accent": "color" }
      ]
    }
  ]
}

CRITICAL: The total number of words across ALL screens and lines MUST equal EXACTLY ${wordCount}. Every input word must appear exactly once, in the original order.`;
}

function screenWordCount(screen: ScreenGroup): number {
  return screen.lines.reduce((sum, l) => sum + l.words.length, 0);
}

/**
 * If a word starting with an uppercase letter (new sentence) appears mid-screen,
 * split the screen so the new sentence starts on a fresh screen.
 * Then merge any screen with fewer than 3 words into its neighbor.
 */
function isUppercaseStart(word: string): boolean {
  return word.length > 0
    && word[0] === word[0]!.toUpperCase()
    && word[0] !== word[0]!.toLowerCase();
}

function enforceSentenceScreenBreaks(screens: ScreenGroup[]): ScreenGroup[] {
  // Step 0: split lines that contain a mid-line sentence start
  const expandedScreens: ScreenGroup[] = [];
  for (const screen of screens) {
    const newLines: ScreenLine[] = [];
    for (const line of screen.lines) {
      let splitIdx = -1;
      for (let w = 1; w < line.words.length; w++) {
        if (isUppercaseStart(line.words[w]!)) {
          splitIdx = w;
          break;
        }
      }
      if (splitIdx > 0) {
        newLines.push({ words: line.words.slice(0, splitIdx), accent: line.accent });
        newLines.push({ words: line.words.slice(splitIdx), accent: false });
      } else {
        newLines.push(line);
      }
    }
    expandedScreens.push({ lines: newLines });
  }

  // Step 1: split screens at sentence boundaries (first word of a line)
  const split: ScreenGroup[] = [];

  for (const screen of expandedScreens) {
    let currentLines: ScreenLine[] = [];

    for (const line of screen.lines) {
      const firstWord = line.words[0] ?? '';

      if (isUppercaseStart(firstWord) && currentLines.length > 0) {
        split.push({ lines: currentLines });
        currentLines = [];
      }

      currentLines.push(line);
    }

    if (currentLines.length > 0) {
      split.push({ lines: currentLines });
    }
  }

  // Step 2: merge tiny screens (< 3 words) into the previous screen
  if (split.length <= 1) {
    return split.map(breakSingleLineScreen);
  }

  const merged: ScreenGroup[] = [split[0]!];

  for (let i = 1; i < split.length; i++) {
    const current = split[i]!;
    if (screenWordCount(current) < 3 && merged.length > 0) {
      const prev = merged[merged.length - 1]!;
      prev.lines.push(...current.lines);
    } else {
      merged.push(current);
    }
  }

  // Step 3: fix single-line screens and cap at 4 lines max
  const fixed: ScreenGroup[] = [];
  for (const screen of merged) {
    const broken = breakSingleLineScreen(screen);
    if (broken.lines.length > 4) {
      for (let j = 0; j < broken.lines.length; j += 3) {
        const chunk = broken.lines.slice(j, Math.min(j + 3, broken.lines.length));
        if (chunk.length === 1 && fixed.length > 0) {
          fixed[fixed.length - 1]!.lines.push(...chunk);
        } else {
          fixed.push({ lines: chunk });
        }
      }
    } else {
      fixed.push(broken);
    }
  }
  // Step 4: merge lonely short words (prepositions, conjunctions) that ended up alone on a line
  for (const screen of fixed) {
    let i = 0;
    while (i < screen.lines.length) {
      const line = screen.lines[i]!;
      const text = line.words.join(' ');
      if (line.words.length === 1 && text.length <= 3) {
        if (i + 1 < screen.lines.length) {
          screen.lines[i + 1]!.words.unshift(...line.words);
          screen.lines.splice(i, 1);
        } else if (i > 0) {
          screen.lines[i - 1]!.words.push(...line.words);
          screen.lines.splice(i, 1);
        } else {
          i++;
        }
      } else {
        i++;
      }
    }
  }

  return fixed;
}

/**
 * If a screen has only 1 line with 3+ words, split it into 2 lines
 * for better visual layout (avoids cramming everything on one line).
 */
function breakSingleLineScreen(screen: ScreenGroup): ScreenGroup {
  if (screen.lines.length !== 1) return screen;

  const line = screen.lines[0]!;
  if (line.words.length < 3) return screen;

  const splitAt = Math.ceil(line.words.length / 2);
  return {
    lines: [
      { words: line.words.slice(0, splitAt), accent: line.accent },
      { words: line.words.slice(splitAt), accent: false },
    ],
  };
}

function logScreens(screens: ScreenGroup[]): void {
  for (let si = 0; si < screens.length; si++) {
    const scr = screens[si]!;
    for (let li = 0; li < scr.lines.length; li++) {
      const ln = scr.lines[li]!;
      const accent = ln.accent ? ` [${ln.accent}]` : '';
      Logger.info(`    S${si + 1} L${li + 1}: "${ln.words.join(' ')}"${accent}`);
    }
  }
}

const REVIEW_SYSTEM_PROMPT = `You are a quality reviewer for subtitle layout on short-form vertical video (Instagram Reels / TikTok). Russian language.

You receive a JSON object with "screens" — a layout produced by another AI. Your job is to find and fix problems.

CHECK FOR THESE ISSUES:
1. A new sentence (word starting with uppercase) must start on a NEW screen (screen boundary). If a capitalized word appears mid-screen, move it and everything after it to a new screen.
2. Each screen should ideally have 2-3 lines. 4 lines are OK when needed to avoid cramming long words on one line. NEVER 5+ lines. Single-line screens are only OK for closing out a sentence.
3. Each screen must have at least 3 words total. If a screen has fewer than 3 words, merge it with the previous or next screen.
4. Each line should have 1-3 words. If a line has 4+ words, split it.
5. A short preposition, conjunction, or particle (от, в, и, на, за, но, а, к, —) must NEVER be alone on a line. Merge it with the next or previous word on the same line.
6. Avoid cramming multiple long words (6+ chars each) on one line. If a line has 2-3 long words, split them across separate lines.
7. Logical units should stay together on the SAME screen and line (e.g. "Додо Пицца" — never split across screens). Tightly bound phrases belong together.
8. Use punctuation (or implied punctuation) as a signal for screen breaks. Where a comma, dash, or clause boundary exists, that's a good place to start a new screen. Example: "от Додо Пиццы," — "Додо Пиццы" must stay together, new screen starts after the comma/clause.
9. Accent marks should be used sparingly (1 per 8-12 lines). Remove excessive accents.
10. Screen breaks should match natural speech rhythm. Read the text aloud — where you would naturally pause or take a breath, that's a good screen boundary. Subtitles reflect spoken rhythm, not just written grammar.

RULES:
- Do NOT change any words or their order. The text must remain EXACTLY the same.
- The total word count must remain EXACTLY the same.
- Only restructure the grouping (screens, lines, accents).
- If everything looks fine, return the input unchanged.

Return JSON: { "screens": [...] } in the same format as the input.`;

async function reviewCustomLayout(
  client: OpenAI,
  screens: ScreenGroup[],
  expectedWordCount: number,
  passNum: number = 2,
): Promise<ScreenGroup[]> {
  try {
    Logger.info(`  Reviewing layout with AI (pass ${passNum})...`);

    const response = await client.chat.completions.create({
      model: 'gpt-5.2',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: REVIEW_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({ screens }) },
      ],
    });

    const content = response.choices[0]?.message?.content;
    if (!content) return [];

    const parsed = JSON.parse(content);
    const reviewed = parsed.screens as ScreenGroup[];
    if (!Array.isArray(reviewed)) return [];

    let total = 0;
    for (const scr of reviewed) {
      for (const ln of scr.lines) total += ln.words.length;
    }

    if (total !== expectedWordCount) {
      Logger.warn(`  Pass ${passNum} changed word count (${total} vs ${expectedWordCount}) — discarding`);
      return [];
    }

    Logger.info(`  Pass ${passNum} result (${total} words, ${reviewed.length} screens):`);
    logScreens(reviewed);

    return reviewed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    Logger.warn(`  Review pass failed: ${msg} — using pass 1 result`);
    return [];
  }
}
