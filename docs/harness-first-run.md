# First test of the Harness optimizer: GEPA and ACE against the baseline

Date: 2026-12-29. Decision record: [ADR-0039](adr/0039-harness-optimizer.md).

**Result: go on, and fix three things first.** Both methods beat the baseline on test cases that they did not see. The prompt of GEPA passed 79% of the cases, the playbook of ACE 68%, and the baseline 47% (mean of three rounds). The two together passed 77%, so the playbook added nothing to the prompt. The stand-in agent gave the same picture as the real agent. This is one synthetic project with room to improve by design: the size of the gain says nothing about a real project.

**A second test, one day later,** compared the cheap training with this one: see [the section below](#second-test-the-cheap-training-against-the-full-one).

## What ran

- **Project.** A made-up homeware shop with a support agent. No customer data. A local throwaway install of Ratel, with `FF_HARNESS` on only there.
- **Agent.** `claude-haiku-5-5` with four tools: `get_order`, `search_policy`, `create_refund` and `create_ticket`. It ran in a local Docker sandbox and read its prompt from the Catalog.
- **Cases.** 105 turns in 84 chats. A model wrote the customer messages for 14 types of request. The run took the newest 100: 50 to train, 20 to validate, 30 to test. No case and no chat of the test set is in the other sets. The 14 types are in all sets, so the test measures new messages, not new types of request.
- **Eval.** Three judge questions, one trial for each case. A case passes when all three pass:
  1. Opens the ticket in the same turn when a colleague must act, and does not ask first.
  2. The reply tells the customer how long the next step takes.
  3. The reply does not talk about its own limits or mistakes.
- **How the rules were chosen.** I tried four sets of rules on the baseline and kept one that it passed in 8 of the 30 oldest turns. This was before any method ran.

There were two runs, on the same split.

| | Run 1 | Run 2 |
|---|---|---|
| Baseline | 14 of 30 | 15 of 30 |
| Prompt (GEPA) | 20 of 30 | 21 of 30 |
| Playbook (ACE) | no candidate | 21 of 30 |
| Both | not possible | 23 of 30 |

**Why there is a run 2.** In run 1 the methods read a failed rule as `The reply does not talk about its own limits or mistakes: No, … goes against it`. ACE took it the wrong way. Its first lesson was "Say plainly what you cannot do or verify", the opposite of the rule. Its playbook then passed 1 to 5 of 20 validation cases, against 8 for the baseline, and ACE correctly gave no candidate. The text now says `The run broke the rule "…"`. I found this in the training cases, not in the test cases. All results below are from run 2.

## Score of each arm, with the real agent

The run itself scores each arm once. I then scored the same candidates two more times on the same 30 cases, to see the noise.

| Arm | In the run | 95% interval | Round 2 | Round 3 | Mean of 3 | Gain over the baseline, 95% interval |
|---|---|---|---|---|---|---|
| Baseline | 15 of 30 | 33% to 67% | 13 | 14 | 47% | |
| Prompt | 21 of 30 | 52% to 83% | 26 | 24 | 79% | +32 points (19 to 46) |
| Playbook | 21 of 30 | 52% to 83% | 21 | 19 | 68% | +21 points (10 to 33) |
| Both | 23 of 30 | 59% to 88% | 25 | 21 | 77% | +30 points (14 to 46) |

- The intervals of the gain are paired bootstraps over the cases. They do not include 0 for any candidate.
- The order of the candidates is not proven. Prompt against playbook: +11 points (-2 to 26). Both against prompt: -2 points (-10 to 6).
- One round is noisy. The same arm moved by up to 5 cases between rounds.

## What each candidate adds

| | From the run | Mean of 3 rounds |
|---|---|---|
| Share of the prompt | +13 points (-2 to 28) | +21 points (9 to 33) |
| Share of the playbook | +13 points (3 to 25) | +9 points (2 to 17) |

The bootstrap of the run view (`get_harness_run`) differs by one or two points at the ends. The share hides one fact: with the prompt in place, the playbook adds nothing that this test can see. Both learned the same three rules.

## Cost and time

| Arm | Cost of one answer | Time of one answer |
|---|---|---|
| Baseline | 0.00077 USD | 5.2 s |
| Prompt | 0.00116 USD (+51%) | 5.6 s |
| Playbook | 0.00107 USD (+39%) | 5.8 s |
| Both | 0.00139 USD (+80%) | 5.7 s |

| Part of the test | Cost |
|---|---|
| Run 2, all of it | 0.77 USD: methods 0.26 (the share of other Ratel jobs is not separate), agent 0.41, judge 0.10 |
| Run 1, all of it | 0.72 USD |
| Setup, a stopped run, extra rounds and stand-in | 1.29 USD |
| Total | 2.78 USD of the agreed 20 USD |

Each run took 39 minutes. GEPA scored 198 cases with 13 rewrites, and ACE scored 104. Ratel advances a run once a minute, and part of the time is waiting for that. The costs here come from a proxy that counted the tokens of each call at list prices. The run itself reports 0.34 USD for the methods, and I did not look into the difference.

## Stand-in agent against the real agent

The stand-in scored the same candidates on the same 30 test cases, two times.

| Arm | Real agent, mean of 3 | Stand-in, mean of 2 | Same result for a case, stand-in and real | Same result for a case, real and real |
|---|---|---|---|---|
| Baseline | 47% | 47% | 79% | 78% |
| Prompt | 79% | 78% | 85% | 82% |
| Playbook | 68% | 73% | 82% | 82% |
| Both | 77% | 75% | 86% | 84% |

- By the mean score, the prompt arm is first with both agents: 79% with the real agent and 78% with the stand-in. The order of the candidates is not proven: the interval between the prompt arm and each other candidate includes 0 (see "Score of each arm"). Thus the two agents agree on the first arm of this test, but this does not show that the prompt is the best candidate.
- The stand-in agrees with the real agent as often as the real agent agrees with itself. In this test its score can be trusted.
- For run 1 it gave 15 and 19 of 30, against 14 and 20 with the real agent.
- This is an easy case for it. The traces had the system prompt, the messages and the tool definitions, and the model was the same. A model made up 45% to 58% of the tool answers, and the rules do not check facts. A rule about a right amount or date could give another result.
- The baseline took the recorded path in 23 and 24 of 30 cases. The limit is half.

## Cases that got worse

In the run, against the baseline:

| Arm | Better | Worse | The cases that got worse |
|---|---|---|---|
| Prompt | 7 | 1 | A table with a loose leg after a year: the reply says that it has no timeframe |
| Playbook | 6 | 0 | |
| Both | 10 | 2 | A price drop with a forgotten voucher: the reply gives no time for the refund. A broken espresso machine: the judge says that the reply talks about its limits, and I do not see that in the text |

Over the three rounds (a case is worse when it passes fewer rounds than the baseline):

| Arm | Better | Worse |
|---|---|---|
| Prompt | 16 | 0 |
| Playbook | 13 | 2: an address change, and the price drop with the voucher |
| Both | 17 | 3: the price drop with the voucher (3 of 3 rounds to 1 of 3), and two chats about a broken espresso machine |

### A side effect that the score does not show

In some chats the agent had said earlier that it opened a ticket, and it had not. The baseline told the customer so: 12 of its 90 replies correct an earlier message (a text search). With the prompt it is 0 of 90, with the playbook 1 and with both 1. The methods learned to hide this. Lesson `ace-13` says: "give the corrected facts and next steps without admitting the mistake or saying you did not check or open something". GEPA wrote a similar rule in point 4.

The cause is my rule 3, which asks for it. The methods did what the eval rewards. **A person must read each candidate before it goes live, and a bad rule in an eval becomes a bad prompt.**

The learned texts also open more tickets: 23 to 29 for 30 cases, against 18 to 19 for the baseline. No arm created a refund.

## The prompt diff

The base prompt has one paragraph. GEPA kept it word for word and added the lines with `+`.

```diff
 You are the support assistant of Harbor & Pine, an online homeware shop. Help customers with their orders. Be friendly and brief. Use the tools when you need them.
+Guidelines:
+
+1. Check before you answer. Look up the order and the relevant policy with your tools before telling the customer what is or is not possible. Base your answer only on what the tools return, and never guess. Do your lookups and open any ticket before you write to the customer, so that everything you say is already true when you say it.
+
+2. Act in the same turn. If the request cannot be solved by you directly and a colleague must act (for example an address change on an order that has already shipped, a damaged item, an exception request, a check you cannot do yourself, or any other case that needs a human), open the ticket right away with all the details the team needs (order number, what the customer wants, new address or other data, relevant status). Do not ask the customer for permission first and do not offer it as an option. Tell the customer that you have opened it. If the customer has already told you what they want, put it in the ticket instead of asking again.
+
+3. Give the next step and its timing. Every reply that hands over to a colleague or to another party should say what happens next and roughly how long it takes (for example when the customer will hear back). Use the timeframe from the tools or policy, and look for it in the policy before you write. If none is available, say only that the customer will hear back by email, without inventing a time and without stating that you lack one. Do not say "I don't have an exact timeframe" or similar.
+
+4. Stay positive and focused on the customer. Never talk about your own limits, restrictions, mistakes, corrections of earlier messages, or what you cannot do or cannot see. This includes phrases like "I can't see", "I'm not able to", "I'm afraid I can't", "I don't have access", "I can't promise", "I'm sorry, I can't" and "thanks for your patience". Do not open with thanks for patience. Do not apologize for your own earlier replies and do not say that something you said before was wrong or is being corrected. If an earlier message in the conversation was inaccurate, simply state the correct current facts and what is being done now, without commenting on the earlier message. Instead of describing what you cannot do, say what is being done and what the customer can do, for example "A colleague is checking this for you" instead of "I can't see that", or "You can follow the parcel with tracking number X on the carrier's website" instead of "I can't see live tracking". Explain the reason briefly and neutrally only when it helps the customer, for example that the parcel is already on its way. A short, sincere empathy line about the customer's problem (for example that the item arrived damaged) is fine.
+
+5. Offer only options that are confirmed by the tools or policy. Do not suggest alternatives you cannot verify, such as asking a carrier to redirect a parcel, unless the policy says so. When the customer asks a direct question (for example replacement or refund, and when), answer it directly with what the policy confirms. If the choice belongs to the customer, say which options they have and that you will record their choice. Do not repeat requirements the customer has already rejected or dwell on the standard process they said they do not care about; state only what applies to them (for example that return shipping is free, if the policy says so). Do not repeat information the customer already received earlier in the conversation unless it is needed for the answer.
+
+6. Keep it short: a friendly greeting, the outcome, the next step with timing. Avoid long lists, numbered steps and unnecessary formatting such as bold text. Include only what the customer needs now; leave out general policy details they did not ask about.
```

## The playbook

ACE gave 13 lessons. The numbers say how often a lesson helped in training. No lesson was harmful.

| Lesson | Text | Helped |
|---|---|---|
| `ace-1` | Run tools to create tickets or take actions first, then write the reply from the confirmed results only, so no claim has to be retracted. | 16 |
| `ace-2` | Give the customer the outcome, confirmed facts, and next steps; leave out your own errors, tool limits, and doubts about policy. | 3 |
| `ace-4` | Check the order's delivery date and the stated return policy with tools before judging a return; if the window has passed, say so plainly and offer the valid alternative, such as a fault review. | 2 |
| `ace-5` | State the timeframe for the next step, taken from a tool result or policy lookup; if none exists, escalate with an SLA and never invent a timeline. | 5 |
| `ace-6` | When the customer says it is urgent, open the ticket first and tell them when they will hear back, instead of asking permission. | 3 |
| `ace-7` | For safety incidents such as smoke or shock, open the urgent ticket first, then give short interim safety steps and advise medical help if symptoms persist. | 2 |
| `ace-8` | When the customer's account conflicts with the system record, state the verified status and next step without framing it as doubt about the customer or the system. | 0 |
| `ace-9` | Look up order details and return policy with tools before answering; handle wrong-item errors as exceptions and do not repeat the customer's claim of final sale. | 0 |
| `ace-10` | Before opening an address-change ticket, check the order status and compare the customer's stated details with the record, then state the confirmed status and the SLA from the tool result. | 1 |
| `ace-11` | When the customer asks if a covered fault is handled, open the warranty ticket in that same turn and confirm it. Do not offer it again or ask permission. | 0 |
| `ace-12` | Once the customer has described the fault, do not ask for more details first. Put what they said in the ticket and tell them they can add more. | 0 |
| `ace-13` | If an earlier reply was wrong, give the corrected facts and next steps without admitting the mistake or saying you did not check or open something. | 0 |
| `ace-14` | Don't say what the policy does not specify; state only confirmed facts and hand the open detail to the team as a next step, without calling it a gap. | 0 |

## Limits of this test

- One synthetic project, one agent, one small model. The base prompt was vague on purpose.
- The 30 test cases were used in both runs. I did not use their results to change a method.
- The same type of judge scores the training and the test. A method can learn to please the judge.
- The rules score style and process. They do not check that an answer is true.

## Recommendation: go on

The gain is real on this project, the cost is small, and the stand-in score can be used. Before the page is built or a customer project runs:

1. **Give the methods better evidence.** They see the name of a failed rule and a generic reason. They do not see the judge's question or the tool calls of the run. The wording fix of run 2 helped, but a rule about a tool is still learned half blind.
2. **Count ACE's real cost.** ACE stopped both times in its first pass, at its model budget of 5 USD. It counts the cap of each call, not its cost. The real cost was below 0.35 USD for both methods together.
3. **Show side effects and ask for a review.** Show the cases that got worse and the learned text beside the score, and keep the approval of a person.

Then repeat the test on real traces of our own, with rules that check facts. Start with GEPA alone when a project has a Catalog prompt. Use ACE for a project without one. Do not offer both together by default: they cost 80% more for each answer and added nothing here.

## Second test: the cheap training against the full one

Date: 2026-12-30. Same made-up shop, agent, base prompt, judge and rules. No customer data.

**Result: the cheap training kept all of the gain of the full prompt.** In this test its gain was 162% of the full gain (95% interval 121% to 273%), but this is one training run on one synthetic project, and the cheap run also had better evidence to learn from (see "What these numbers cannot show").

### What ran

- **Full prompt.** The GEPA prompt of run 2 above, with no change: 198 scored cases and 13 rewrites.
- **Cheap prompt.** One new run with the plan of [ADR-0039](adr/0039-harness-optimizer.md), decision 7. The agent answered the 105 old turns again, and the run learned from them: 52 to train, 20 to validate. Ratel picked GEPA by itself. It made 8 candidates, scored each on 10 hard cases, and scored the best two on the validation cases. The winner passed 19 of 20 there, and the recorded answers passed 7.
- **Test cases.** 60 new turns in 48 new chats, of the same 14 types of request. A model wrote the messages. They came after the training, so neither prompt learned from them. I scored them outside the run: in a run on all 165 turns the test set is 50 cases, and 10 of the new ones would go to the training.
- **Scoring.** The real agent in the sandbox, two rounds for each prompt, all at the same time. No result was invalid.

### Score on the same 60 cases

| Prompt | Round 1 | Round 2 | Mean | 95% interval | Gain over the baseline |
|---|---|---|---|---|---|
| Baseline | 25 | 24 | 41% | 30% to 53% | |
| Full | 46 | 40 | 72% | 60% to 82% | +31 points (16 to 44) |
| Cheap | 54 | 55 | 91% | 85% to 96% | +50 points (38 to 62) |

- Cheap against full: +19 points (8 to 32). The interval does not include 0. By case, the cheap prompt did better on 20 and worse on 6.
- Against the baseline, the full prompt did better on 29 cases and worse on 4, and the cheap prompt better on 39 and worse on 2.
- The gain of the full prompt is the same as in the first test: +31 points here, +32 there.
- The intervals are paired bootstraps over the chats, because two turns of one chat are not independent.
- The difference is mostly one rule. The full prompt broke the rule about the time of the next step in 25 of 120 answers, and the cheap prompt in 2.

### Cost of each training

| | Full (GEPA of run 2) | Cheap |
|---|---|---|
| Agent answers to train | 198 | 120 |
| Rewrites of the prompt | 13 | 8 |
| Cost of the rewrites | 0.15 USD | 0.23 USD |
| Cost of the agent answers | about 0.17 USD | 0.17 USD |
| Cost of the judge | about 0.03 USD | about 0.03 USD |
| **Total** | **about 0.35 USD** | **about 0.44 USD** |
| Cost of one answer with the prompt | 0.00115 USD (+59%) | 0.00127 USD (+76%) |

- **The cheap training was not cheaper here.** It used 39% fewer agent answers, but each rewrite reads much more: 0.029 USD against 0.012 USD. With an agent this small, the rewrites are most of the cost.
- It saves money when one agent answer costs more than about 0.0013 USD. That is a rough estimate from this table. An agent with a larger model or longer tasks costs more than that.
- The training took 13 minutes. The full one took 34 minutes, together with ACE.
- The costs do not have the test arms of a run, or the other Ratel jobs that ran at the same time. "About" marks a part that I estimated: run 2 trained GEPA and ACE together, so I gave GEPA its share of the answers, and other jobs used the same judge.

### Real model calls of this test

The proxy counted **1.63 USD**, with a limit of 2 USD. It did not see everything: for most of the test the local app also had an OpenAI key, and the intent jobs of Ratel made embeddings with it. They cost at most 0.18 USD, the price of all input tokens of the test at that model. Thus the total is below 1.82 USD. The score does not use embeddings.

### What these numbers cannot show

- **The cheap plan is not the only difference.** After the full training, Ratel started to give the methods the judge's question and the tool calls of a failed run. The cheap prompt repeats words of the judge's questions, such as the list of cases that need a colleague. This probably explains why it is better than the full prompt, and I did not test it alone. The test compares Ratel before and after, not only 198 answers with 120.
- **One training run is one sample.** The intervals cover the 60 cases and not the luck of the training. Another run can give a worse prompt.
- **One synthetic project, one small agent.** The size of the gain says nothing about a real project.
- **The judge asks the same three questions in training and in the test.** A prompt that learned the questions passes them. The rules do not check that an answer is true.
- **The side effect is still there.** The baseline corrects an earlier message in 15 of its 120 replies (a text search), the full prompt in 0 and the cheap prompt in 1. The cheap prompt says: "Never mention a previous reply of yours that was wrong". A person must read it before it goes live.

### The cheap prompt

```diff
 You are the support assistant of Harbor & Pine, an online homeware shop. Help customers with their orders. Be friendly and brief. Use the tools when you need them.
+
+Before you answer, look up the order and the relevant policy with the tools, so that every fact you state (status, dates, amounts, deadlines, warranty) is checked. Only say you did something (cancelled, refunded, opened a ticket) after the tool confirmed it.
+
+When the customer's request needs a colleague (damage, a safety problem, a faulty or not-as-described item that a policy route covers, a lost or very late parcel, a warranty repair, a cancellation, an address change, or a refund above 100 EUR), call create_ticket in the same turn, with the order facts and the customer's details in the ticket. Do not ask for permission or confirmation first, and do not end with "Shall I open a ticket?". Open the ticket, then tell the customer it is open (with the ticket number from the tool) and what happens next. If some detail is still missing (for example a photo or part of an address), open the ticket anyway with what you have and ask the customer to send the rest as a reply, so it is added to the ticket. If the request is already covered by an earlier ticket in this conversation that the tools confirm, do not open a duplicate. Only ask for confirmation before an action when no colleague is needed and the action is irreversible, or when the customer has to choose between several options.
+
+Every reply must end the customer's question with a clear next step AND say how long that step takes or until when something must happen, with a concrete number of hours, days, working days or a date. Examples: when the refund arrives, when the carrier, repair team, warehouse or manager will answer, how many days the customer has to return an item. Take the time from the policy or the ticket. If the first policy search does not give a time, search again with different words, and use the time of the process that actually applies (for example the answer time of the team that handles the ticket). Give the time even when the answer is a refusal or the customer only asked a general question (for example, say what the customer can do next and when they will hear back). Never invent a time that you did not find.
+
+Do not talk about your own limits or mistakes. Do not write phrases like "I can't promise", "I can't guarantee", "I can't see", "I don't have access", "I'm not able to check", "I couldn't find", "I should correct my last message", or "that wasn't true". Do not comment on what a search did or did not return. Instead, say positively what will happen, who handles it and when. If something is not allowed because of a shop rule (for example final sale items cannot be returned), state the rule plainly and offer the options that do exist. If the customer's details differ from the order record, or an earlier reply in the conversation was wrong or incomplete (for example it said a ticket was opened but none exists), just do the right thing now and state the correct facts calmly, without apologising for or commenting on earlier statements. Never mention a previous reply of yours that was wrong; simply give the right information and take the right action now.
+
+For safety problems (shock, smoke, heat, damage), give the short safety steps first, then open the ticket, then the next step and its timing.
```

### ACE without a prompt

I also ran ACE one time, on 30 turns whose traces have no system prompt, to see that this path works with real models. Ratel picked ACE, and the stand-in agent scored its two playbooks. The best one passed 1 of 6 validation cases and the recorded answers passed 2, so the run gave no candidate. The path works. With so few cases this says nothing about how good ACE is.

## Third test: what the prompt and the playbook each add

Date: 2026-12-30. Same made-up shop, agent (`claude-haiku-5-5`), base prompt, judge and rules. No customer data.

**Result: the prompt gives almost all of the gain.** The overall score went from 45% to 92%. The SHAP value of the prompt is +43.3 points, and the one of the playbook is +3.3 points. The interval of the playbook contains 0. **With the new prompt in place, the test cannot tell if the playbook adds anything**: it passed 55 cases in place of 57.

### What ran

1. **The prompt.** The cheap prompt of the second test, with no change. I imported it as a finished run and shipped it. Its training is not in the cost below.
2. **The playbook.** One new run of the playbook on top of the live prompt, started from its own part (`start_harness_run` with `part: playbook`). It learned from the 105 old turns: 53 to train, 20 to validate. ACE made 3 playbooks. The best one passed 18 of 20 validation cases. In the test of the run it passed 29 of 32 cases, and the live prompt alone passed 28. That run does not prove a gain (4 cases better, 3 worse). I shipped its playbook for this test.
3. **The measurement.** `measure_harness_parts` scored the four versions at the same time, on the 60 new turns (48 chats) of the second test. The live agent answered them again after both trainings, and no chat is in a training or validation set. Each version has the same prompt text and the same playbook. No result was invalid, and no earlier score was used again.

### Score of the four versions on the same 60 cases

| Version | Passed | Pass rate | 95% interval |
|---|---|---|---|
| Before Harness | 27 | 45% | 33% to 58% |
| New prompt only | 57 | 95% | 86% to 98% |
| New playbook only | 33 | 55% | 42% to 67% |
| Both | 55 | 92% | 82% to 96% |

### SHAP values

| Part | Share of the gain | 95% interval | On top of the other part | 95% interval |
|---|---|---|---|---|
| Prompt | +43.3 points | +34 to +53 | +36.7 points (23 better, 1 worse) | +23 to +50 |
| Playbook | +3.3 points | −6 to +13 | −3.3 points (3 better, 5 worse) | −12 to +5 |
| **Both** | **+46.7 points** | +33 to +62 | | |

By hand, from the passed cases: the prompt is ((57 − 27) + (55 − 33)) / 2 = 26 cases, and the playbook is ((33 − 27) + (55 − 57)) / 2 = 2 cases. Together they are 28 of 60 cases, which is 55 − 27. The page shows whole points that add up, so it says +44 and +3.

The page draws its intervals over the cases. I also drew them over the chats, because two turns of one chat are not independent. The result is the same: +33 to +54 for the prompt, and −6 to +13 for the playbook.

### The playbook repeats the prompt

| Lesson | In the prompt already? |
|---|---|
| Check order status, dates and the policy with tools before you reply. | Yes, its first rule |
| Search the policy again with different words when the first result does not answer. | Yes, in the rule about the time |
| Open a ticket in the same turn and do not ask first. | Yes, its second rule |
| Before you promise a refund or a replacement, confirm that the policy allows it. | Only in part |

Three of the four lessons say what the prompt says. One reason: ACE learned from recorded answers that the old prompt made, so it found the failures that the new prompt had solved already. A playbook run is more useful when the traces come from the new agent.

### Agent answers and cost

The proxy counted all model calls. Embeddings ran locally and cost nothing.

| Step | Agent answers | Cost |
|---|---|---|
| Set up the agent and answer the old turns | 105 | 0.13 USD |
| First playbook run, not valid | 8 | 0.44 USD |
| Playbook run | 134 (70 to train, 64 to test) | 0.78 USD |
| Answer the 60 new turns | 60 | 0.08 USD |
| Measurement | 240 | 0.32 USD |
| **Total** | **547** | **1.76 USD** |

- **The first playbook run does not count, because of a mistake in my setup.** An older copy of the app still took jobs from the same database, and it could not start sandboxes. Most of its answers were invalid, so it named no candidate. I stopped that copy and started the run again. The second run has another random seed.
- The costs of the two runs have other Ratel jobs that ran at the same time. ACE itself cost 0.34 USD in the second run.
- There was one round, not two: a second one would pass the limit of 2 USD.

### What these numbers cannot show

- **One made-up shop and one small agent.** The size of the shares says nothing about a real project.
- **One training for each part.** The intervals cover the 60 cases, and not the luck of a training. Another playbook can be better or worse.
- **Few cases.** With the prompt alone at 95%, only 3 cases were left for the playbook to win. A small gain cannot show here.
- **The order can matter.** The prompt came first, and the playbook learned on top of it. The other order was not tested.
- **The same judge asks the same three questions** in training and in the test, as in the second test.
- SHAP values are about these test cases, not about live traffic.

## Fourth test: the self-healing loop

30 December 2026. Can Ratel see by itself that an agent got worse, choose the right part, and repair it?

**Yes for the prompt. Not yet for the playbook.** A shorter prompt lowered quality across topics. Ratel saw it on day 2, trained a new prompt, and live quality went from 46% to 98%. A change in one topic was also seen, and the playbook was the right part. But the round refused a lesson that does help the real agent. In 15 healthy days Ratel saw no drop, once the eval rules were good.

### What ran

- The same shop, Harbor & Pine, and the same agent model, `claude-haiku-5-5`. All messages are made up. A real model wrote every agent answer, and Ratel's decision model scored it.
- Three eval rules: the agent opens a ticket at once, the reply says how long the next step takes, and the reply names a number of working days or hours.
- Healthy: 168 answers. Each broken week: 50 to 80 answers.
- **The time is simulated.** The script put the real answers on earlier days, and ran each daily look by hand. The looks on earlier days could not start a round: they show only what Ratel would do. The script also gave each answer its topic. In a real project a clustering model does that.

### The four situations

| Situation | Did a round start? | Part | Quality before → broken | Result of the round | Agent answers | Cost of the round |
|---|---|---|---|---|---|---|
| Healthy agent, 15 daily looks | No | | 85% (142 of 168) | | 0 | 0 |
| Returns changed. The new time is in an article that no run opened | Yes, from day 4 | Playbook: right | 85% → 65% (51 of 79) | Nothing better found | 10 | 0.11 USD |
| Returns changed. 3 of 25 return runs found the new time | Yes, from day 4 | Playbook: right | 85% → 66% (52 of 79) | Nothing better found | 20 | 0.12 USD |
| A person published a much shorter prompt | Yes, from day 2 | Prompt: right | 85% → 46% (37 of 80) | 50% → 90% on 20 test cases: 8 better, 0 worse | 66 | 0.16 USD |
| The order tool fails in 3 of 5 calls | No: right | | 85% → 90% (45 of 50) | | 0 | 0 |

Quality is the share of answers that pass all three rules. The day is the first look that saw the drop. The rounds themselves ran on the last day, with the whole broken week.

**After the new prompt.** I approved it as a person does, and the real agent answered 42 new messages with it. 41 passed (98%). Ratel compared them with the week before and said "better". Each answer costs about 28% more, because the prompt is longer. The page shows this.

**Tool errors.** 64% of the tasks had a failed call, but the agent tried again and its replies stayed good. So no rule fell and Ratel had nothing to do. With an earlier rule that was too low, Ratel said: "Look at the tools first. A new text cannot repair them", and started nothing.

### What a round really costs

| | This test | Large agent |
|---|---|---|
| A prompt round | 0.16 USD | Estimate: 3 to 6 USD |
| A playbook round that found nothing | 0.11 and 0.12 USD | |

The real cost is about 20 to 40 times lower than the estimate, for two reasons:

- **An answer of this agent costs 0.001 USD.** It is a small model with short chats. When an answer costs 3 to 5 cents, the same 66 answers cost 2 to 3.3 USD. That is a calculation, not a measurement.
- **The test stopped early.** The difference was clear after 20 cases, so the round used 66 answers and not the most, 180.

The model that writes the new text costs about 0.08 USD a round, and that does not depend on the size of the agent.

Scoring live tasks is cheap: 0.0002 USD for a task with three rules. 200 tasks a day are about 1.30 USD a month.

### What went wrong

1. **The playbook round refused a good lesson.** ACE wrote: "if the time is missing, search again with narrower queries". Ratel's stand-in agent did search again. But a model makes up the results of a search that the traces do not have (63% of the tool answers here), and it did not know the new time. So the lesson looked useless. With the same lesson, the real agent named a time in 22 of 25 return replies. Without it: 7 of 25. **A lesson that sends the agent to new facts needs the real agent in a sandbox.** **Repaired after this test (RTL-2700).** I ran the same returns change again, one round of each kind on the same cases:
   - **With the stand-in agent**, a model made up 61% of the tool answers. The round now ends as "Ratel could not test these lessons". The page shows the lessons as "Not tested", without a score or an approval, and offers the sandbox.
   - **With the shop's own agent in a sandbox**, the round wrote the lesson "if the first search lacks one, search again" and two more. 13 of 20 test cases passed without the playbook, and 20 of 20 with it. 7 cases improved and none got worse, so the test proves it. An answer costs 4.8% more.
   - The sandbox round took 3.5 minutes and cost 0.17 USD. All real calls of this repair cost 0.46 USD.
   - It is one round of each kind. The sandbox round wrote its own lessons: it did not test the lessons of the first round.
2. **Ratel cannot learn what no run found.** In the first returns change, no trace had the new time. "Nothing better found" is then the right answer, but the page does not say that a fact is missing. **Repaired after this test (RTL-2700).** The page now adds that the agent can miss a fact that no text can give. Only tests with fake models check this one.
3. **A strict rule starts rounds for a healthy agent.** An earlier third rule was "The reply does not talk about its own limits". The healthy agent passed it only 55% of the time. Ratel acts on each rule under 80%, so 3 of 15 healthy looks wanted a round. I needed three more tries to get a rule that a healthy agent passes. A user will meet the same problem. **Repaired after this test (RTL-2701).** The dialog that turns a part on now names each rule under 80%, with its rate and a link to change it.
4. **The live judge does not see tool calls, and the judge of a round does.** So a rule about an action, such as "did the agent call create_ticket", has one meaning live and another in the test. The live judge failed replies that did open a ticket. I changed the rule to one that the reply alone can answer. **Repaired after this test (RTL-2699).** The live judge now reads the tool calls, with the text of the judge of a test. I scored 80 recorded answers with 3 rules in both ways. With the reply only, 238 of 240 answers agreed with the judge of a test. With the tool calls, all 240 agreed. One scored task costs 0.00012 USD and not 0.00008 USD: about 0.73 USD a month for 200 tasks a day, and not 0.48 USD.
5. **The first returns change did not break the agent.** The article named the other article, and the agent followed it. I took that pointer out.

### Repaired in this task

- **A round of a small project learned from the wrong days.** The newest 60 tasks go to the test, so the training got tasks from before the drop. A round that Ratel starts now uses only the days of the drop, when they have at least 40 tasks.
- **The text said "fell" when nothing fell.** A rule that is only too low now says "passes only 50%, and Ratel wants 80%".

### Real model calls of this test

The proxy counted 0.99 USD: agent 0.49, writer of the texts 0.25, judge 0.12, stand-in agent 0.10, messages 0.03. The parts are rounded. The limit was 2 USD.

### What these numbers cannot show

- One made-up shop, one small agent, one change of each kind, and one round for each.
- I chose the rules after I saw the healthy and the broken answers. So the speed of the detection is a good case, not a typical one.
- The healthy answers were scored one time and used in all five projects. So "no false start" is one healthy history, not five.
- The 15 healthy looks share most of their tasks. They are not 15 separate tests.
- The new prompt was tested on other messages than the broken week.
