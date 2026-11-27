CREATE TABLE "command_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"command" text NOT NULL,
	"status" text DEFAULT 'collecting' NOT NULL,
	"step" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_sessions_status_check" CHECK ("command_sessions"."status" in ('collecting', 'confirming', 'completed', 'cancelled', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "command_sessions" ADD CONSTRAINT "command_sessions_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_sessions_user_status_idx" ON "command_sessions" USING btree ("user_id","status");