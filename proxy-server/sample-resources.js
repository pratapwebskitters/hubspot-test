// Only the original placeholder URLs use these samples. Real catalog links pass through.
const samples = new Map([
  [
    "https://example.com/resources/pipeline.pdf",
    `Pmorix | Pipeline planning guide
Demo worksheet

Map one opportunity from first conversation to renewal.

1. Discovery
   What prompted the enquiry? Record the business problem, decision maker and timeframe.
   Exit when the customer agrees on a problem worth solving.

2. Evaluation
   Name the person reviewing the proposal and the criteria they will use.
   Exit when the buying team confirms fit and budget.

3. Decision
   Record the approval date, outstanding objection and owner of the next step.
   Close only after a clear decision. Record the reason for a loss.

Weekly review
   For each open deal, write the last customer action, next commitment and due date.
   If no commitment exists, confirm interest before moving the deal forward.`,
  ],
  [
    "https://example.com/resources/automation",
    `Pmorix | First steps in automation
Course preview · Practice a lead handoff

Goal
Route each new quote request to one person and give them enough context to reply.

Exercise
1. In a test workspace, choose a sample Contact with a quote estimate.
2. Check the associated Deal and its itemized Note.
3. Assign one owner and create a follow-up task due the next business day.
4. Repeat the same request. Confirm the existing task is reused before starting another.
5. Check what happens when an owner is unavailable. Define a fallback queue.

Success check
Can a rep see the customer's requested service, estimated cost and next step without opening another tool?`,
  ],
  [
    "https://example.com/resources/retention.pdf",
    `Pmorix | A retention playbook
Illustrative case study · Fictional service team

Problem
A service team kept renewal dates in personal calendars. When owners changed, customers repeated their history.

Change
The team moved renewal dates and next steps onto associated CRM records. At 60 days before renewal the owner reviewed outcomes. At 30 days they agreed on next steps. At 14 days unresolved decisions went to a shared review.

Review questions
Which upcoming renewals lack an owner? Which have no customer-confirmed next step?
Track both counts each week alongside renewal rate before deciding whether the new process works.`,
  ],
]);
export function resource(url) {
  const sample = samples.get(url.href);
  return sample ? { sample } : { url: url.href };
}
