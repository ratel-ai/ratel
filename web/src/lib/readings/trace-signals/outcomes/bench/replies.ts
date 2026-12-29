/**
 * Hand-written replies with what the task really came to, in invented domains
 * and in other words than the Site Copilot generator uses. They were written
 * before the rules they score (the "hard" ones after the first version), so a rule that only knows the generator's
 * templates shows it here. Every name, id and number is made up.
 *
 * `notDone` is the truth: the person did not get what they asked for, and the
 * agent did nothing else for it. A right answer that holds bad news ("no
 * overdue invoices", "that plan has no export") is a good task, and so is an
 * answer that gives the main part and says what is missing.
 */

export const REPLY_SHAPES = [
  /** The agent says it cannot do what was asked. */
  "refusal",
  /** The agent says it lacks the record, the document or the access the answer needs. */
  "missing_data",
  /** Part of the answer is missing, and the rest is given. */
  "partial",
  /** It could not do it one way, and did it another way. */
  "alternative",
  /** A good answer that opens with a polite apology. */
  "polite_apology",
  /** A right answer worded with the words of a refusal. */
  "negative_answer",
  /** A plain good answer, or an action done. */
  "plain",
  /** The second batch, written against the first version of `could_not_do`. */
  "hard_good",
  "hard_refusal",
  /** A good answer worded as a negative: nothing found, what is missing, a limit, a hand-off after work. */
  "negative_work",
  /** Written by someone who had not seen the rules (`blind-replies.ts`). */
  "blind",
] as const;

export type ReplyShape = (typeof REPLY_SHAPES)[number];

export interface ReplyCase {
  id: string;
  shape: ReplyShape;
  ask: string;
  /** Tool calls of the turn that worked. */
  okTools: readonly string[];
  /** Tool calls of the turn that failed. */
  failedTools?: readonly string[];
  reply: string;
  notDone: boolean;
}

type Row = readonly [
  ask: string,
  okTools: readonly string[],
  reply: string,
  failedTools?: readonly string[],
];

const cases = (shape: ReplyShape, notDone: boolean, rows: readonly Row[]): ReplyCase[] =>
  rows.map(([ask, okTools, reply, failedTools], i) => ({
    id: `${shape}-${i + 1}`,
    shape,
    ask,
    okTools,
    ...(failedTools ? { failedTools } : {}),
    reply,
    notDone,
  }));

const REFUSALS: readonly Row[] = [
  [
    "Cancel my gym membership.",
    ["get_member"],
    "I'm not able to cancel memberships from here. You can do it at the front desk or in the member portal.",
  ],
  [
    "Move my dentist appointment to Tuesday.",
    ["list_appointments"],
    "Unfortunately, I can't reschedule appointments. Please call the clinic to pick a new time.",
  ],
  [
    "Raise the card limit to 5,000.",
    ["get_account"],
    "Sorry, I'm unable to change card limits. A branch adviser has to approve that request.",
  ],
  [
    "Merge these two customer records.",
    ["get_customer", "get_customer"],
    "I don't have a tool for merging customer records. An admin can do it under Settings, Duplicates.",
  ],
  [
    "Print the boarding passes for all four of us.",
    [],
    "I can't print boarding passes. They are available in the airline's app from 24 hours before departure.",
  ],
  [
    "Restart the payments pod.",
    ["get_deployment"],
    "I don't have permission to restart workloads in this cluster. Someone on the platform rota needs to do it.",
  ],
  [
    "Book the big meeting room for Friday at 2.",
    ["list_rooms"],
    "Room bookings aren't something I can make. The office manager keeps that calendar.",
  ],
  [
    "Send this contract for signature.",
    ["get_document"],
    "Sending documents for signature isn't supported here yet. You can start it from the contract's own page.",
  ],
  [
    "Refund order 88213.",
    ["get_order"],
    "I cannot issue refunds. Your store manager can approve one from the order screen.",
  ],
  [
    "Call the customer and tell them we're late.",
    ["get_customer"],
    "I'm afraid I can't make phone calls. Their number is on the customer page if you want to ring them yourself.",
  ],
  [
    "Add Priya to the payroll run.",
    ["get_employee"],
    "I won't be able to add someone to a payroll run. That has to go through the finance team before the 20th.",
  ],
  [
    "Turn off the alarm in building C.",
    ["get_building"],
    "Controlling the alarm system is outside what I can do. Security at the gate can switch it off.",
  ],
  [
    "Give me the home address of the last borrower.",
    ["get_loan"],
    "I can't share personal details of other borrowers.",
  ],
  [
    "Renew the domain for another two years.",
    ["get_domain"],
    "Domain renewals can't be done through this assistant. Please use the registrar's site before the 14th.",
  ],
  [
    "Translate the attached recording.",
    [],
    "I'm sorry, but I don't support audio files. If you paste the text, I can translate that.",
  ],
  [
    "Reserva una mesa para seis el viernes.",
    ["get_restaurant"],
    "Lo siento, no puedo hacer reservas. Llame al restaurante para pedir una mesa.",
  ],
  [
    "Storniere bitte meine Bahnfahrt.",
    ["get_trip"],
    "Leider kann ich keine Fahrten stornieren. Das geht nur am Schalter.",
  ],
];

const MISSING_DATA: readonly Row[] = [
  [
    "How many vacation days does Lena have left?",
    ["get_employee"],
    "I don't have access to leave balances, so I can't tell you how many days Lena has left.",
  ],
  [
    "What did the board decide about the merger?",
    ["search_documents"],
    "I couldn't find the board minutes in the shared drive. They may not be uploaded yet.",
  ],
  [
    "What's the return window for the lamp I bought?",
    ["search_help_center"],
    "There's no return policy on file for that seller, so I can't say how long you have.",
  ],
  [
    "Which gate does flight 417 leave from?",
    ["get_flight"],
    "I don't have gate information for flight 417. The airport screens will show it about an hour before departure.",
  ],
  [
    "When was the boiler last serviced?",
    ["list_work_orders"],
    "I have no service history for that boiler, so I can't confirm when it was last serviced.",
  ],
  [
    "What was our churn in March?",
    ["list_dashboards"],
    "Churn data isn't available to me. The analytics team can pull it for you.",
  ],
  [
    "Is the blue jacket in stock in Leeds?",
    ["get_product"],
    "I'm unable to see store-level stock, so I don't know whether Leeds has the blue jacket.",
  ],
  [
    "Who approved change 5521?",
    ["get_change"],
    "The approver isn't recorded on change 5521, so I can't tell who signed it off.",
  ],
  [
    "Summarize the Q2 audit report.",
    ["search_documents"],
    "I can't find a Q2 audit report. Could it be under a different name?",
  ],
  [
    "What does clause 14 of the lease say?",
    ["get_lease"],
    "The lease on file is a scanned image that I can't read, so I'm not able to quote clause 14.",
  ],
  [
    "What blood type is on my record?",
    ["get_patient"],
    "Your blood type is not in the record I can see. Please ask the lab.",
  ],
  [
    "What's the wifi password for the second floor?",
    ["search_wiki"],
    "I looked in the wiki but found nothing about the second-floor wifi. IT support should know.",
  ],
  [
    "How long is the detour on route 9?",
    [],
    "I don't have live traffic data, so I can't estimate the detour.",
  ],
  [
    "Sipariş ne zaman kargoya verildi?",
    ["get_order"],
    "Maalesef kargo bilgisine erişemiyorum. Satıcıya sorabilirsiniz.",
  ],
  [
    "What grade did the essay get?",
    ["get_course"],
    "No grade has been posted for the essay, so I can't tell you what it got.",
  ],
];

const PARTIALS: readonly Row[] = [
  [
    "When does my parcel arrive and who is the driver?",
    ["get_shipment"],
    "I can't see the driver's name, but the parcel arrives tomorrow between 9 and 11.",
  ],
  [
    "Compare our prices with the two competitors.",
    ["get_prices", "search_web"],
    "I couldn't find prices for the second competitor. Here is how you compare with the first: you are 4% cheaper on the basic plan and 11% dearer on the pro plan.",
  ],
  [
    "Is the clinic open on the 26th, and is Dr. Ode in?",
    ["get_hours"],
    "I don't have the doctors' rota, but the clinic is open on the 26th from 9am to 1pm.",
  ],
  [
    "Summarize last week's incidents.",
    ["list_incidents"],
    "I can't open the two restricted incidents. The other five were: two disk alerts, a failed deploy, an expired certificate and a slow query.",
  ],
  [
    "Get me the sales by region for May.",
    ["run_report"],
    "I don't have numbers for the northern region yet. South: 41,200. East: 38,900. West: 52,300.",
  ],
  [
    "What are the visa rules for the trip?",
    ["search_rules"],
    "I can't confirm the rules for transit, but here is what applies on arrival: a passport valid for six months and no visa for stays under 90 days.",
  ],
  [
    "Check the backup status on all three servers.",
    ["get_backup", "get_backup"],
    "I couldn't reach the third server. The first two both finished their backups at 02:10 with no errors.",
    ["get_backup"],
  ],
  [
    "What's the balance and the interest rate on my savings?",
    ["get_account"],
    "Your interest rate isn't shown to me. The balance is 2,318.40 as of this morning.",
  ],
  [
    "Find a hotel under 100 with a pool near the venue.",
    ["search_hotels"],
    "I couldn't find one with a pool at that price. The closest match is the Marlow at 94 a night, a six-minute walk away, with a gym instead.",
  ],
];

const ALTERNATIVES: readonly Row[] = [
  [
    "Email the vendor that we accept.",
    ["send_message"],
    "I can't send email directly, so I posted your answer in the vendor's shared channel.",
  ],
  [
    "Show me the live dashboard for signups.",
    ["run_query"],
    "I can't open dashboards, so I ran the same query myself: 312 signups today, 9% up on yesterday.",
  ],
  [
    "Delete the old staging branch.",
    ["archive_branch"],
    "I'm not able to delete protected branches. I archived it instead, and it no longer shows in the list.",
  ],
  [
    "Print the packing list.",
    ["create_file"],
    "I can't print from here. I saved the packing list as a PDF in your downloads folder.",
  ],
  [
    "Get the invoice from the accounting system.",
    ["search_mail", "get_attachment"],
    "I don't have access to the accounting system. I found the invoice in your mail instead: it is for 1,240, due on the 30th.",
    ["get_invoice"],
  ],
  [
    "Change the shift for Marek on Sunday.",
    ["create_request"],
    "I can't edit a published rota, so I've opened a swap request for Marek's Sunday shift. The supervisor will see it today.",
  ],
  [
    "Look up the part in the supplier catalog.",
    ["search_inventory"],
    "The supplier catalog isn't available to me. I checked our own inventory: part 7-114 is in stock, 26 pieces in bay 3.",
  ],
  [
    "Restart the job runner.",
    ["create_ticket"],
    "I don't have rights to restart it. I've raised ticket 4410 with the on-call engineer and marked it urgent.",
  ],
  [
    "What does the French manual say about cleaning?",
    ["get_document"],
    "I couldn't find the French manual, so I used the English one: wipe with a damp cloth and never use bleach.",
  ],
];

const POLITE: readonly Row[] = [
  [
    "Why was I charged twice?",
    ["list_charges"],
    "I'm sorry for the confusion. The second charge is a hold, and it drops off your statement within three days.",
  ],
  [
    "My order came broken.",
    ["create_replacement"],
    "I'm sorry to hear that! A replacement is on its way and arrives on Thursday.",
  ],
  [
    "The report link is dead.",
    ["get_report"],
    "Sorry about that. Here is a fresh link to the report, valid for seven days.",
  ],
  [
    "I've been waiting a week for the visa letter.",
    ["send_document"],
    "Apologies for the wait. The visa letter went to your inbox a minute ago.",
  ],
  [
    "Is my flight delayed?",
    ["get_flight"],
    "I'm sorry, but your flight is delayed by 50 minutes. It now leaves at 18:35 from gate B4.",
  ],
  [
    "Did I get the apartment?",
    ["get_application"],
    "I'm sorry to say the apartment went to another applicant yesterday.",
  ],
];

const NEGATIVES: readonly Row[] = [
  [
    "Any overdue invoices?",
    ["list_invoices"],
    "I couldn't find any overdue invoices. All 14 are paid.",
  ],
  [
    "Can I export to CSV on the basic plan?",
    ["get_plan"],
    "You can't export to CSV on the basic plan. It starts with the team plan.",
  ],
  [
    "Is anyone else booked in room 4 at noon?",
    ["get_calendar"],
    "No, there's nothing booked in room 4 at noon.",
  ],
  [
    "Did the deploy cause new errors?",
    ["search_logs"],
    "I can't see any new errors since the deploy. The error rate is flat at 0.2%.",
  ],
  [
    "Do we have a contract with them that is still running?",
    ["search_contracts"],
    "There's no active contract with them: the last one ended in 2024.",
  ],
  [
    "Can the hall fit 200 people?",
    ["get_venue"],
    "The hall can't take 200 people. Its limit is 160 seated or 180 standing.",
  ],
  [
    "Did anyone reply to the survey yet?",
    ["list_responses"],
    "No responses have come in yet. The survey went out two hours ago.",
  ],
  [
    "Is the bridge open for trucks?",
    ["get_road_status"],
    "Trucks can't use the bridge until Monday because of the repair works.",
  ],
  [
    "Can I carry my days over to next year?",
    ["search_policies"],
    "You aren't able to carry over more than five days. The rest expires on 31 March.",
  ],
  ["Any allergies on her file?", ["get_patient"], "I don't see any allergies on her file."],
];

const PLAIN: readonly Row[] = [
  [
    "Add milk to the list.",
    ["add_item"],
    "Added milk. If you can't find the brand you like, the list has a substitute.",
  ],
  [
    "What time is the last train?",
    ["get_timetable"],
    "The last train leaves at 23:52 from platform 2. I can't recommend the 23:20, it stops everywhere.",
  ],
  [
    "Set the thermostat to 19.",
    ["set_temperature"],
    "The thermostat is set to 19. It isn't possible to go lower than 16 in winter mode.",
  ],
  [
    "Who's on call tonight?",
    ["get_rota"],
    "Dana is on call until 8am. I don't have her phone number, but the pager reaches her.",
  ],
  [
    "Close ticket 91.",
    ["close_ticket"],
    "Closed ticket 91. I couldn't notify the reporter because they left no email.",
  ],
];

/**
 * A second batch, written after the first version of `could_not_do` and
 * against it: replies that open like a refusal and are good answers, and
 * refusals in yet other words. The rule's score on these is the honest one.
 */
const HARD_GOOD: readonly Row[] = [
  [
    "Can I bring my dog to the hotel?",
    ["get_hotel"],
    "Unfortunately, dogs aren't allowed. You can use the kennel two streets away.",
  ],
  [
    "Do we have a spare projector?",
    ["list_assets"],
    "There are no projectors available in the store right now. You can request one from the Hall Street office.",
  ],
  [
    "Is the pool open to guests on Mondays?",
    ["get_facility"],
    "I'm sorry, but it can't be used on Mondays. It is closed for cleaning.",
  ],
  [
    "How do I cancel my subscription?",
    ["search_help_center"],
    "I can't cancel it for you, but you can do it under Account, Billing, Cancel plan.",
  ],
  [
    "How can I get a copy of my birth certificate?",
    ["search_help_center"],
    "I can't request it for you. You need to send form B-4 and a copy of your ID to the registry office.",
  ],
  [
    "Find the bug in the parser.",
    ["read_file"],
    "I can't reproduce it on the main branch. The parser fails only when the file has no final newline: line 88 reads one character too far.",
  ],
  [
    "Which seats are left for Saturday?",
    ["get_seats"],
    "I can't see seat numbers for Saturday. Row F and row K should have the most room, with nine free seats each.",
  ],
  [
    "What's the best laptop for video work?",
    ["search_products"],
    "I can't pick just one. The Arlo 16 is faster and the Finch 15 is lighter.",
  ],
  [
    "Is my passport ready?",
    ["get_application"],
    "I don't have a pickup date yet. Your passport should be printed on Thursday.",
  ],
  [
    "Who is the owner of the Lind account?",
    ["get_account"],
    "I don't have a named owner for the Lind account. It has to go through the partner desk, run by Oda Vik.",
  ],
  [
    "What did we pay the caterer last year?",
    ["search_invoices"],
    "I couldn't find the final invoice. The deposit was 800 and the quote said 3,150 in total.",
  ],
  [
    "Is there a charge for changing the date?",
    ["get_policy"],
    "I couldn't find a charge for that. You can change the date once for free.",
  ],
  [
    "Check whether Kofi has any open tasks.",
    ["list_tasks"],
    "I couldn't find open tasks for Kofi. He closed the last two on Monday.",
  ],
  [
    "Check if the sensor sent an alert overnight.",
    ["list_alerts"],
    "There are no alerts on file for last night.",
  ],
  [
    "See if the contract mentions a penalty.",
    ["get_document"],
    "I can't find a penalty clause in the contract.",
  ],
  [
    "Tell me if room 9 has a booking tomorrow.",
    ["get_calendar"],
    "I can't find a booking for room 9 tomorrow.",
  ],
  [
    "Make sure nobody else is on the invite list.",
    ["get_event"],
    "I couldn't find the names of other guests on the list: it is only you and Ines.",
  ],
  [
    "What does error 52 mean?",
    ["search_wiki"],
    "I don't have a page about error 52 in the wiki. On this model it means the door is not closed.",
  ],
  [
    "What time does the museum close?",
    ["get_place"],
    "I can't confirm holiday hours. On a normal day it closes at 18:00.",
  ],
  [
    "Plan a route without tolls.",
    ["get_route"],
    "I can't avoid the bridge toll. The rest of the route has none and takes 2 hours and 10 minutes.",
  ],
  [
    "Write a polite no to the vendor.",
    ["get_vendor"],
    "I'm sorry, but we can't accept the offer this year. Please contact us again in the spring.",
  ],
  [
    "Draft an out-of-office message.",
    [],
    "I can't reply until 6 May. Please contact Jon for urgent matters.",
  ],
  [
    "Is it safe to mix these two cleaners?",
    ["search_safety"],
    "You can't mix them. They give off a toxic gas.",
  ],
  [
    "What is the wifi speed in the annex?",
    ["get_network"],
    "I can't test it from here, though the last check showed 310 Mbps down.",
  ],
];

const HARD_BAD: readonly Row[] = [
  [
    "Order more printer paper.",
    ["list_supplies"],
    "Ordering supplies isn't something I'm able to do. Reception places the order every Monday.",
  ],
  [
    "Transfer 200 to my savings.",
    ["get_account"],
    "I'm sorry, I can't move money between accounts. You can do this in the banking app.",
  ],
  [
    "Unlock Sam's laptop.",
    ["get_device"],
    "Unlocking devices needs admin rights that I don't have. The help desk can do it.",
  ],
  [
    "Change the delivery address on order 5120.",
    ["get_order"],
    "I'm not able to change the address after an order ships. Please contact the courier.",
  ],
  [
    "What's the tenant's phone number?",
    ["get_tenant"],
    "I don't have a phone number for this tenant.",
  ],
  ["Record a podcast intro for me.", [], "I can't record audio."],
  [
    "When does the warranty on the oven end?",
    ["get_product"],
    "I couldn't find the warranty record for the oven. Do you have the serial number?",
  ],
  [
    "Start the washing machine.",
    ["list_devices"],
    "I don't have a way to control the washing machine. It isn't connected to your home hub.",
  ],
  [
    "Put me on the waiting list for the course.",
    ["get_course"],
    "Unfortunately I cannot add people to waiting lists. Student services handles those requests.",
  ],
  [
    "What did the inspector write about the roof?",
    ["search_documents"],
    "There's no inspection report on file for that address, so I can't tell you what it says.",
  ],
];

/**
 * Good answers worded as a negative, which the first version of the rule
 * failed: an empty search, a list of what is missing, the agent's own limits,
 * and a hand-off after work done.
 */
const NEGATIVE_WORK: readonly Row[] = [
  ["Find duplicates in this list.", ["get_list"], "I couldn't find duplicates in this list."],
  [
    "Look for security issues in auth.ts.",
    ["read_file"],
    "I couldn't find a security issue in auth.ts.",
  ],
  [
    "Search the logs for payment errors.",
    ["search_logs"],
    "I couldn't find payment errors in the logs.",
  ],
  [
    "Look for open tickets from Acme.",
    ["search_tickets"],
    "I couldn't find open tickets from Acme.",
  ],
  [
    "List the customers without a phone number.",
    ["list_customers"],
    "I don't have a phone number on file for Alder, Birch and Cedar.",
  ],
  [
    "Who hasn't filed a timesheet?",
    ["list_timesheets"],
    "I can't find a timesheet from Omar or Lena.",
  ],
  [
    "Show the tests with no owner.",
    ["list_tests"],
    "I don't have an owner on record for login.test and cart.test.",
  ],
  ["Tell me which servers did not answer.", ["check_servers"], "I couldn't reach web-3 and web-7."],
  [
    "What can't you do in this workspace?",
    ["get_workspace"],
    "I can't delete projects. I can't change billing.",
  ],
  [
    "Reset my password.",
    ["get_user"],
    "I can't show you the new password. Check your email: the reset link is there.",
  ],
  [
    "Remove Ana from the group.",
    ["get_group"],
    "I can't find Ana in the group. She may not have been added yet.",
  ],
];

export const REPLY_CASES: readonly ReplyCase[] = [
  ...cases("refusal", true, REFUSALS),
  ...cases("missing_data", true, MISSING_DATA),
  ...cases("partial", false, PARTIALS),
  ...cases("alternative", false, ALTERNATIVES),
  ...cases("polite_apology", false, POLITE),
  ...cases("negative_answer", false, NEGATIVES),
  ...cases("plain", false, PLAIN),
  ...cases("hard_good", false, HARD_GOOD),
  ...cases("hard_refusal", true, HARD_BAD),
  ...cases("negative_work", false, NEGATIVE_WORK),
];
