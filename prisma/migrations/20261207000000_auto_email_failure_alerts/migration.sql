-- Failure alerts (Automated Emails settings): when the current failure streak began and when it was last emailed
ALTER TABLE "AutoEmail" ADD COLUMN "failingSince" TIMESTAMP(3);
ALTER TABLE "AutoEmail" ADD COLUMN "failureAlertedAt" TIMESTAMP(3);
