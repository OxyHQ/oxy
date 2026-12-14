-- oxy:deploy-phase=pre
ALTER TABLE "signed_records" VALIDATE CONSTRAINT "signed_records_type_check";
