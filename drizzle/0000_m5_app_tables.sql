CREATE TABLE "guest_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"redeemed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"budget_requests" integer NOT NULL,
	"budget_tokens" integer NOT NULL,
	CONSTRAINT "guest_invites_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "guest_invites_budgets_positive" CHECK ("guest_invites"."budget_requests" > 0 AND "guest_invites"."budget_tokens" > 0)
);
--> statement-breakpoint
CREATE TABLE "tool_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" text NOT NULL,
	"user_id" text NOT NULL,
	"tool" text NOT NULL,
	"schema_version" integer NOT NULL,
	"input" jsonb NOT NULL,
	"output_summary" text NOT NULL,
	"status" text NOT NULL,
	"latency_ms" integer NOT NULL,
	CONSTRAINT "tool_calls_status_check" CHECK (status IN ('ok', 'error'))
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"guest_invite_id" uuid,
	"request_id" text NOT NULL,
	"kind" text NOT NULL,
	"key_source" text NOT NULL,
	"role" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	CONSTRAINT "usage_events_kind_check" CHECK (kind IN ('chat', 'guard', 'ingest')),
	CONSTRAINT "usage_events_key_source_check" CHECK (key_source IN ('byok_anthropic', 'guest', 'dev_local')),
	CONSTRAINT "usage_events_role_check" CHECK (role IN ('chat', 'guard'))
);
--> statement-breakpoint
CREATE TABLE "user_bans" (
	"user_id" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_guest_invite_id_guest_invites_id_fk" FOREIGN KEY ("guest_invite_id") REFERENCES "public"."guest_invites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_calls_request_idx" ON "tool_calls" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "usage_events_user_created_idx" ON "usage_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "usage_events_guest_idx" ON "usage_events" USING btree ("guest_invite_id");