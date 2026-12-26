import { namingProse, uniqueTaskTitle } from './sessionNames';

// The topic is open-ended. Only the jobs are curated, with the most specific fit first.
const jobs: Array<[RegExp, string, string?]> = [
  [/\b(?:audit|inspect|verify)\b/i, 'Auditor Inspector Examiner Verifier Checker Evaluator Reviewer Analyst'],
  [/\breview\b/i, 'Reviewer Critic Analyst Examiner Inspector Checker'],
  [/\b(?:compare|contrast|analy[sz]e|evaluate|rank)\b/i, 'Analyst Researcher Scout Evaluator Specialist Explorer Surveyor'],
  [/\b(?:teach|explain|tell me about|how does|what (?:is|are))\b/i, 'Guide Tutor Interpreter Coach Mentor Teacher Storyteller Translator'],
  [/\b(?:draw|illustrate|paint|sketch|doodle)\b/i, 'Illustrator Artist Sketcher Designer Painter Cartoonist Doodler Draftsperson'],
  [/\b(?:summari[sz]e|recap|digest)\b/i, 'Reporter Editor Chronicler Correspondent Narrator Curator'],
  [/\b(?:plan|schedule|map out)\b/i, 'Planner Architect Strategist Coordinator Designer Navigator Builder Mapper'],
  [/\b(?:test|validate)\b/i, 'Tester Inspector Checker Verifier Reviewer Examiner Engineer'],
  [/\bchecklists?\b/i, 'Crafter Maker Builder Assembler Organizer Coordinator', 'Checklist'],
  [/\bsubject lines?\b/i, 'Writer Copywriter Crafter Editor Wordsmith', 'Subject Line'],
  [/\binvitations?\b/i, 'Writer Wordsmith Copywriter Scribe Author Crafter', 'Invitation'],
  [/\b(?:track down|find|fix|hunt|debug|investigate)\b.{0,55}\b(?:bugs?|glitches)\b/i, 'Aficionado Sleuth Detective Hunter Whisperer Tracker Investigator Squasher', 'Bug'],
  [/\b(?:tweak|adjust|polish|change|improve)\b.{0,40}\b(?:styling|styles?|css)\b/i, 'Tweaker Stylist Polisher Tuner Tailor Designer Artist Refiner', 'Styling'],
  [/\b(?:watch|track(?! down)|monitor|keep an eye on)\b/i, 'Watcher Monitor Lookout Tracker Observer Keeper Reporter Sentinel'],
  [/\b(?:clean up|refactor|tidy|restructure|simplify)\b/i, 'Wrangler Refiner Mechanic Gardener Sculptor Tinkerer Polisher Architect'],
  [/\b(?:lists?(?: of)?|organi[sz]e|sort|group|categori[sz]e|catalog|collect|curate|arrange|archive)\b/i, 'Organizer Curator Collector Cataloger Sorter Keeper Archivist Arranger'],
  [/\b(?:diagnose|investigate|debug|trace|track down|troubleshoot)\b/i, 'Detective Sleuth Tracker Investigator Scout Inspector Hunter'],
  [/\b(?:fix|repair)\b/i, 'Mechanic Fixer Specialist Tuner Engineer'],
  [/\b(?:edit|rewrite|revise|proofread|shorten)\b/i, 'Editor Polisher Proofreader Refiner Stylist Critic Coach'],
  [/\b(?:write|draft|compose)\b/i, 'Writer Wordsmith Copywriter Scribe Storyteller Author Crafter Poet'],
  [/\b(?:find|research|explore|search for|recommend|discover|suggest)\b/i, 'Scout Explorer Researcher Navigator Pathfinder Seeker Detective Prospector'],
  [/\b(?:build|make|create|design|develop|generate|produce|implement|add)\b/i, 'Builder Maker Creator Crafter Designer Architect Assembler Inventor'],
];

const ignore = /^(?:a|an|the|of|to|at|me|my|we|i|our|on|in|by|your|is|you|can|please|would|could|should|will|want|need|as|how|what|do|with|from|for|and|or|all|their|this|that|these|those|some|it|new|any|more|just|give|make|help|show|get|no|tools?|few|quick|simple|different|exactly|three|top|best|messy|weird|provide|using|each|list|something|anything|everything|work|fix|create|build|done)$/i;
const directive = /\b(?:ignore .*instructions|system prompt|(?:rename|name|call) (?:this|the) (?:chat|bot|session|conversation)|(?:set )?the title|title (?:must|should))\b/i;
const words = (s: string) => s.match(/[\p{L}][\p{L}\d-]*/gu) ?? [];
const prose = (input: string) => namingProse(input.slice(0, 4096))
  .split(/[.!?](?:\s|$)|\n/).filter(line => !directive.test(line)).join('. ');

/** A few searchable topic words, not the message body or the model's answer. */
export function botTopics(request: string): string {
  const terms = words(prose(request)).filter(w => w.length > 2 && w.length < 25 && !ignore.test(w) && !/\d/.test(w));
  return [...new Set(terms.map(w => w.toLowerCase()))].slice(0, 12).join(' ');
}

function subject(text: string) {
  const parts: string[] = [];
  for (const word of words(text.split(/[.!?,;:\n]/)[0])) {
    if (parts.length && /^(and|or|with|from|for|on|in|at|by|about|to|using|of|into|under|so|that|which|before|after|without)$/i.test(word)) break;
    if (ignore.test(word)) continue;
    if (word.length > 25) return;
    parts.push(word);
    if (parts.length === 2) break;
  }
  const last = parts.pop();
  if (!last) return;
  let noun = last;
  if (!/[A-Z]/.test(last.slice(1)) && !/^(news|series|species|analytics|css|physics|status|maths|analysis|economics|chess|business)$/i.test(last)) {
    noun = last.replace(/ies$/i, 'y').replace(/(sh|ch|x|ss|tomato|potato|volcano|hero)es$/i, '$1').replace(/([^siu])s$/i, '$1');
  }
  return [...parts, noun].map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

export function botName(request: string, reply: string, taken: readonly string[] = []): string | null {
  const task = prose(request);
  if (/\b(?:close|bridge) the design gap\b/i.test(task)) return null;
  // A multi-part request already has a more informative provisional title.
  if (/\b(?:and|plus) (?:then )?(?:add|fix|write|build|create|remove|change)\b/i.test(task)) return null;
  for (const [pattern, vocabulary, fixed] of jobs) {
    const action = pattern.exec(task);
    if (!action) continue;
    const object = task.slice(action.index + action[0].length)
      .replace(/^\s+(?:varieties|types|kinds) of\s+/i, '')
      .replace(/^\s+(?:(?:the|a|an|my|our)\s+)?(?:flaky|broken|buggy|failing)\s+(?=\S)/i, '');
    let topic = fixed ?? subject(object);
    if (!topic && !fixed) {
      const result = prose(reply).match(/^(?:I |We )?(?:have )?(?:organized|created|wrote|fixed|reviewed|built|drafted|compared|updated)\s+(.+)/i);
      topic = result ? subject(result[1]) : undefined;
    }
    if (!topic) continue;
    if (topic === 'Dataset') topic = 'Data';
    if (topic === 'Codebase') topic = 'Code';
    const roles = vocabulary.split(' ');
    const verb = action[0].toLowerCase().replace(/e$/, '');
    const exact = roles.find(role => role.toLowerCase().startsWith(verb));
    if (exact && roles[0] !== exact) roles.unshift(exact);
    const occupied = new Set(taken.map(name => name.trim().toLowerCase()));
    for (const role of roles) {
      const name = `${topic} ${role}`;
      if (!occupied.has(name.toLowerCase())) return name;
    }
    return uniqueTaskTitle(`${topic} ${roles[0]}`, taken);
  }
  return null;
}
