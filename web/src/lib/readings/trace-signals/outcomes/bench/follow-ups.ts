/**
 * Hand-written pairs of messages from one person, with whether the second one
 * belongs to the task of the first. Invented domains, no real text. The
 * look-alikes are written to fool a rule: the same question about another
 * order, a new request that opens with "no", a "try" that is not a retry.
 *
 * `beforeWorked` is what the turn between the two messages came to by the
 * trace: a repeat of a question that was answered may be a wish to look again
 * later, so a retry or a repeat joins only a turn that did not succeed.
 */

export const FOLLOW_UP_SHAPES = [
  "retry",
  "repeat",
  "objection",
  /** Another thing asked about in almost the same words. */
  "other_subject",
  /** A new request that opens like a follow-up. */
  "new_request",
  /** The same words after a turn that succeeded: a fresh look. */
  "asked_after_success",
] as const;

export type FollowUpShape = (typeof FOLLOW_UP_SHAPES)[number];

export interface FollowUpCase {
  id: string;
  shape: FollowUpShape;
  before: string;
  beforeWorked: boolean;
  next: string;
  /** The second message is about the same task as the first. */
  sameTask: boolean;
}

type Row = readonly [before: string, beforeWorked: boolean, next: string];

const pairs = (shape: FollowUpShape, sameTask: boolean, rows: readonly Row[]): FollowUpCase[] =>
  rows.map(([before, beforeWorked, next], i) => ({
    id: `${shape}-${i + 1}`,
    shape,
    before,
    beforeWorked,
    next,
    sameTask,
  }));

export const FOLLOW_UP_CASES: readonly FollowUpCase[] = [
  ...pairs("retry", true, [
    ["Where is parcel 55102?", false, "Try again"],
    ["What's the balance on account 7731?", false, "can you retry that?"],
    ["Pull the May sales report.", false, "One more time please"],
    ["Is the pump in stock?", false, "Please try once more."],
    ["Get the exchange rate for the krona.", false, "Still nothing? Check again."],
    ["Fetch the lab results for sample 12.", false, "give it another go"],
    ["Show the open tickets.", false, "Any luck now?"],
  ]),
  ...pairs("repeat", true, [
    ["When does flight 417 land?", false, "When does flight 417 land?"],
    ["Has invoice 2093 been paid?", false, "has invoice 2093 been paid"],
    ["Who is on call this weekend?", false, "Who is on call this weekend?? I need to know now."],
    ["Book a table for six on Friday.", false, "Please book a table for six on Friday."],
    ["What's the status of claim 88-1204?", false, "So what's the status of claim 88-1204?"],
    ["Is room 4 free at noon tomorrow?", false, "Is room 4 free tomorrow at noon?"],
  ]),
  ...pairs("objection", true, [
    ["Move the call to Tuesday.", true, "No, I said Tuesday, not Thursday."],
    ["What did we spend on travel?", true, "That's not right, travel was higher than that."],
    ["Archive the old project.", true, "That's the wrong project."],
    ["Send the summary to Ana.", true, "Not Ana Ruiz, I meant Ana Vidal."],
    ["List the open orders.", true, "That's not what I asked for."],
    ["When is the hearing?", true, "You gave me last year's date."],
    ["Add two seats to the plan.", true, "Wrong, it should be two seats, not twelve."],
    ["Show me flights to Porto.", true, "I asked about Porto, not Portland."],
  ]),
  ...pairs("other_subject", false, [
    ["Has invoice 2093 been paid?", false, "Has invoice 2094 been paid?"],
    ["When does flight 417 land?", false, "When does flight 471 land?"],
    ["PO-771 delivery status?", false, "PO-717 delivery status?"],
    ["Is room 4 free at noon?", false, "Is room 5 free at noon?"],
    ["What's the weather in Oslo on Friday?", false, "What's the weather in Bergen on Friday?"],
    ["Has Dana finished the training?", false, "Has Marek finished the training?"],
    ["Is the blue jacket in stock in Leeds?", false, "Is the red jacket in stock in Leeds?"],
    ["Show the sales for May.", false, "Show the sales for June."],
    ["Close ticket 91.", false, "Reopen ticket 91."],
  ]),
  ...pairs("new_request", false, [
    ["Any overdue invoices?", true, "No problem. Can you list the unpaid ones for June?"],
    ["Who's on call tonight?", true, "Right, and who is on call tomorrow?"],
    ["Book the hall for the 9th.", false, "I want to try the new booking form, where is it?"],
    ["How do I reset my password?", true, "The last invoice looks wrong, can you check it?"],
    ["Set the thermostat to 19.", true, "Not urgent, but can you order new filters?"],
    ["Where is parcel 55102?", false, "Never mind the parcel. What are your opening hours?"],
    ["List the open orders.", true, "Thanks! Now export them to a file."],
    ["What's the refund policy?", true, "No more questions on that. How do I change my address?"],
    ["Restart the job runner.", false, "Who is the owner of the job runner?"],
    ["Check the backups.", true, "Try the same check on the mail server."],
    // Added after the first score, against the objection wording.
    ["What's the return policy?", true, "You sent me the wrong shoes. How do I return them?"],
    ["What's the return policy?", true, "Wrong item arrived, can I swap it?"],
    ["Where is parcel 55102?", true, "I asked for a refund last week, any news?"],
    ["When do you open?", true, "I wanted to ask about gift cards too."],
    ["Which size is this?", true, "It was the wrong size, can I send it back?"],
    ["Who approved the budget?", true, "That's right. Now show me the next one."],
  ]),
  ...pairs("asked_after_success", false, [
    ["Any new tickets?", true, "Any new tickets?"],
    ["What's the queue length?", true, "What's the queue length now?"],
    ["Check the backups.", true, "Check again"],
  ]),
];
