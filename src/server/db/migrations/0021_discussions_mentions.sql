ALTER TABLE "conversations" ADD COLUMN "subject_type" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "mentions" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_subject_uq" ON "conversations" USING btree ("subject_type","subject_id");--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_subject_check" CHECK (("conversations"."kind" = 'submission') = ("conversations"."subject_type" is not null and "conversations"."subject_id" is not null));--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_subject_type_check" CHECK ("conversations"."subject_type" is null or "conversations"."subject_type" in ('submission', 'own_use'));--> statement-breakpoint
-- A discussion stays with its record: the subject never changes once set.
DROP TRIGGER conversations_locked ON conversations;--> statement-breakpoint
CREATE TRIGGER conversations_locked BEFORE UPDATE ON conversations
  FOR EACH ROW EXECUTE FUNCTION numbers_locked('kind', 'direct_key', 'created_by', 'created_at', 'subject_type', 'subject_id');
