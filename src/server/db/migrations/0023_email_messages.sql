CREATE TABLE "email_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"submission_id" uuid,
	"document_id" uuid,
	"reference" text,
	"transport" text NOT NULL,
	"from_address" text NOT NULL,
	"to_addresses" text[] NOT NULL,
	"cc_addresses" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"attachment_path" text,
	"attachment_name" text,
	"attachment_type" text,
	"attachment_size" bigint,
	"attachment_sha256" text,
	"status" text NOT NULL,
	"error" text,
	"error_detail" text,
	"request_id" text,
	"redirected_to" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_by" uuid NOT NULL,
	"last_attempt_by" uuid,
	"last_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_date_set" date,
	CONSTRAINT "email_messages_attachment_path_unique" UNIQUE("attachment_path"),
	CONSTRAINT "email_messages_kind_check" CHECK ("email_messages"."kind" in ('test', 'acknowledgement', 'deficiency', 'certificate', 'receipt')),
	CONSTRAINT "email_messages_status_check" CHECK ("email_messages"."status" in ('sending', 'sent', 'failed')),
	CONSTRAINT "email_messages_transport_check" CHECK ("email_messages"."transport" in ('graph', 'log')),
	CONSTRAINT "email_messages_subject_check" CHECK (("email_messages"."kind" = 'test') = ("email_messages"."submission_id" is null)),
	CONSTRAINT "email_messages_sent_check" CHECK (("email_messages"."status" = 'sent') = ("email_messages"."sent_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_last_attempt_by_users_id_fk" FOREIGN KEY ("last_attempt_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_messages_submission_idx" ON "email_messages" USING btree ("submission_id","created_at");--> statement-breakpoint
CREATE INDEX "email_messages_created_idx" ON "email_messages" USING btree ("created_at");--> statement-breakpoint
CREATE TRIGGER email_messages_no_delete BEFORE DELETE ON email_messages FOR EACH ROW EXECUTE FUNCTION reject_delete();--> statement-breakpoint
-- What was sent, to whom, by whom and when never changes.
CREATE TRIGGER email_messages_locked BEFORE UPDATE ON email_messages
  FOR EACH ROW EXECUTE FUNCTION numbers_locked('kind', 'submission_id', 'document_id', 'reference', 'transport', 'from_address', 'to_addresses', 'cc_addresses', 'subject', 'body', 'attachment_path', 'attachment_name', 'attachment_type', 'attachment_size', 'attachment_sha256', 'sent_by', 'created_at', 'sent_at', 'sent_date_set');--> statement-breakpoint
-- A sent email stays sent.
CREATE OR REPLACE FUNCTION email_messages_sent_final() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'sent' AND NEW.status IS DISTINCT FROM 'sent' THEN
    RAISE EXCEPTION 'email %: a sent email stays sent', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER email_messages_sent_final BEFORE UPDATE ON email_messages
  FOR EACH ROW EXECUTE FUNCTION email_messages_sent_final();
