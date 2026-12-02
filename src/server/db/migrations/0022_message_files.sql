CREATE TABLE "message_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" bigint NOT NULL,
	"conversation_id" uuid NOT NULL,
	"blob_path" text NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_files_blob_path_unique" UNIQUE("blob_path")
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_body_length_check";--> statement-breakpoint
ALTER TABLE "message_files" ADD CONSTRAINT "message_files_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_files" ADD CONSTRAINT "message_files_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_files" ADD CONSTRAINT "message_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_files_message_idx" ON "message_files" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "message_files_conversation_idx" ON "message_files" USING btree ("conversation_id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_body_length_check" CHECK (char_length("messages"."body") <= 4000);--> statement-breakpoint
CREATE TRIGGER message_files_no_delete BEFORE DELETE ON message_files FOR EACH ROW EXECUTE FUNCTION reject_delete();--> statement-breakpoint
-- What was sent, by whom and when never changes.
CREATE TRIGGER message_files_locked BEFORE UPDATE ON message_files
  FOR EACH ROW EXECUTE FUNCTION numbers_locked('message_id', 'conversation_id', 'blob_path', 'file_name', 'content_type', 'size_bytes', 'uploaded_by', 'uploaded_at');
