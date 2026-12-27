// Who an AI call is for. Passed down to the call so its cost can be attributed.
// Optional everywhere: a call with no context is still recorded, with no trade.
export type AiUsageContext = {
  contractorId: string | null;
  jobId?: string | null;
};
