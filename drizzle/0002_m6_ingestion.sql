CREATE TABLE "extraction_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"extracted" jsonb NOT NULL,
	"payload" jsonb,
	"quote" text NOT NULL,
	"locator" jsonb NOT NULL,
	"passage_verified" boolean NOT NULL,
	"char_start" integer,
	"char_end" integer,
	"quote_occurrences" integer DEFAULT 0 NOT NULL,
	"normalization_version" integer NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"validation_errors" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewer_notes" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"promoted_record_id" uuid,
	"promoted_slug" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extraction_candidates_kind_check" CHECK (kind IN ('measurement', 'event', 'claim', 'label')),
	CONSTRAINT "extraction_candidates_status_check" CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
	CONSTRAINT "extraction_candidates_span" CHECK (("extraction_candidates"."passage_verified" AND "extraction_candidates"."char_start" >= 0 AND "extraction_candidates"."char_end" > "extraction_candidates"."char_start" AND "extraction_candidates"."quote_occurrences" > 0) OR (NOT "extraction_candidates"."passage_verified" AND "extraction_candidates"."char_start" IS NULL AND "extraction_candidates"."char_end" IS NULL AND "extraction_candidates"."quote_occurrences" = 0)),
	CONSTRAINT "extraction_candidates_findings_array" CHECK (jsonb_typeof("extraction_candidates"."findings") = 'array'),
	CONSTRAINT "extraction_candidates_approvable" CHECK ("extraction_candidates"."status" <> 'approved' OR ("extraction_candidates"."passage_verified" AND "extraction_candidates"."payload" IS NOT NULL AND cardinality("extraction_candidates"."validation_errors") = 0)),
	CONSTRAINT "extraction_candidates_promoted_when_approved" CHECK (("extraction_candidates"."promoted_record_id" IS NULL AND "extraction_candidates"."promoted_slug" IS NULL) OR "extraction_candidates"."status" = 'approved'),
	CONSTRAINT "extraction_candidates_promoted_slug_format" CHECK ("extraction_candidates"."promoted_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "extraction_candidates_reviewed" CHECK ("extraction_candidates"."status" = 'pending' OR ("extraction_candidates"."reviewed_by" IS NOT NULL AND "extraction_candidates"."reviewed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ingestion_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"source_slug" text NOT NULL,
	"site_slug" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"payload_schema_version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"stats" jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ingestion_runs_provider_check" CHECK (provider IN ('local', 'api')),
	CONSTRAINT "ingestion_runs_finished_after_start" CHECK ("ingestion_runs"."finished_at" >= "ingestion_runs"."started_at")
);
--> statement-breakpoint
CREATE TABLE "source_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_slug" text NOT NULL,
	"source_id" uuid,
	"text" text NOT NULL,
	"content_hash" text NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"url" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_snapshots_slug_format" CHECK ("source_snapshots"."source_slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "source_snapshots_hash_format" CHECK ("source_snapshots"."content_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "extraction_candidates" ADD CONSTRAINT "extraction_candidates_run_id_ingestion_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingestion_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingestion_runs" ADD CONSTRAINT "ingestion_runs_snapshot_id_source_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."source_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extraction_candidates_run_idx" ON "extraction_candidates" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "extraction_candidates_status_idx" ON "extraction_candidates" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ingestion_runs_snapshot_idx" ON "ingestion_runs" USING btree ("snapshot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_snapshots_source_hash_unique" ON "source_snapshots" USING btree ("source_slug","content_hash");