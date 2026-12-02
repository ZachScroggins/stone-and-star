CREATE TABLE "alignment_hypotheses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"structure_id" uuid NOT NULL,
	"claim_id" uuid,
	"title" text NOT NULL,
	"axis_label" text NOT NULL,
	"kind" text NOT NULL,
	"meridian" text,
	"axis_deg" double precision NOT NULL,
	"axis_uncertainty_deg" double precision NOT NULL,
	"target_key" text NOT NULL,
	"target_name" text NOT NULL,
	"epoch_start" integer NOT NULL,
	"epoch_end" integer NOT NULL,
	CONSTRAINT "alignment_hypotheses_slug_unique" UNIQUE("slug"),
	CONSTRAINT "alignment_hypotheses_slug_format" CHECK ("alignment_hypotheses"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "alignment_hypotheses_evidence_when_verified" CHECK ("alignment_hypotheses"."unverified" OR cardinality("alignment_hypotheses"."evidence_ids") > 0),
	CONSTRAINT "alignment_hypotheses_kind_check" CHECK (kind IN ('culmination', 'rising', 'setting')),
	CONSTRAINT "alignment_hypotheses_meridian_check" CHECK (meridian IN ('north', 'south')),
	CONSTRAINT "alignment_hypotheses_culmination_meridian" CHECK ("alignment_hypotheses"."kind" <> 'culmination' OR "alignment_hypotheses"."meridian" IS NOT NULL),
	CONSTRAINT "alignment_hypotheses_uncertainty" CHECK ("alignment_hypotheses"."axis_uncertainty_deg" >= 0),
	CONSTRAINT "alignment_hypotheses_epochs" CHECK ("alignment_hypotheses"."epoch_end" >= "alignment_hypotheses"."epoch_start"),
	CONSTRAINT "alignment_hypotheses_target_key" CHECK (target_key ~ '^(sun|moon|star|planet):[A-Za-z0-9-]+$')
);
--> statement-breakpoint
CREATE TABLE "anchors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"structure_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"elevation_m" double precision,
	CONSTRAINT "anchors_slug_unique" UNIQUE("slug"),
	CONSTRAINT "anchors_slug_format" CHECK ("anchors"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "anchors_evidence_when_verified" CHECK ("anchors"."unverified" OR cardinality("anchors"."evidence_ids") > 0),
	CONSTRAINT "anchors_kind_check" CHECK (kind IN ('structure-center', 'corner', 'viewpoint', 'marker')),
	CONSTRAINT "anchors_coordinates_range" CHECK ("anchors"."lat" BETWEEN -90 AND 90 AND "anchors"."lon" BETWEEN -180 AND 180)
);
--> statement-breakpoint
CREATE TABLE "claim_proponents" (
	"claim_id" uuid NOT NULL,
	"proponent_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "claim_proponents_claim_id_proponent_id_pk" PRIMARY KEY("claim_id","proponent_id")
);
--> statement-breakpoint
CREATE TABLE "claim_sources" (
	"claim_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "claim_sources_claim_id_source_id_pk" PRIMARY KEY("claim_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"structure_id" uuid,
	"question_id" uuid,
	"side" text,
	"statement" text NOT NULL,
	"reception" text NOT NULL,
	"basis" text NOT NULL,
	"held_by" text,
	"evidence_cited" text[] DEFAULT '{}'::text[] NOT NULL,
	"limits" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "claims_slug_unique" UNIQUE("slug"),
	CONSTRAINT "claims_slug_format" CHECK ("claims"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "claims_evidence_when_verified" CHECK ("claims"."unverified" OR cardinality("claims"."evidence_ids") > 0),
	CONSTRAINT "claims_side_check" CHECK (side IN ('mainstream', 'alternative')),
	CONSTRAINT "claims_reception_check" CHECK (reception IN ('consensus', 'debated', 'minority', 'unassessed', 'withdrawn')),
	CONSTRAINT "claims_basis_check" CHECK (basis IN ('measured', 'documented', 'inferred', 'numerical_pattern', 'hypothesis')),
	CONSTRAINT "claims_question_has_side" CHECK (("claims"."question_id" IS NULL) = ("claims"."side" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"source_id" uuid NOT NULL,
	"text" text NOT NULL,
	"locator" text NOT NULL,
	"char_start" integer,
	"char_end" integer,
	"passage_verified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evidence_slug_unique" UNIQUE("slug"),
	CONSTRAINT "evidence_slug_format" CHECK ("evidence"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "evidence_char_span" CHECK (("evidence"."char_start" IS NULL AND "evidence"."char_end" IS NULL) OR ("evidence"."char_start" >= 0 AND "evidence"."char_end" > "evidence"."char_start"))
);
--> statement-breakpoint
CREATE TABLE "measurement_properties" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"unit" text NOT NULL,
	CONSTRAINT "measurement_properties_key_format" CHECK ("measurement_properties"."key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);
--> statement-breakpoint
CREATE TABLE "measurements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"structure_id" uuid NOT NULL,
	"property" text NOT NULL,
	"condition" text NOT NULL,
	"value" double precision NOT NULL,
	"uncertainty" double precision,
	"method" text,
	"preferred" boolean DEFAULT false NOT NULL,
	CONSTRAINT "measurements_slug_unique" UNIQUE("slug"),
	CONSTRAINT "measurements_slug_format" CHECK ("measurements"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "measurements_evidence_when_verified" CHECK ("measurements"."unverified" OR cardinality("measurements"."evidence_ids") > 0),
	CONSTRAINT "measurements_condition_check" CHECK (condition IN ('as_built', 'surviving', 'reconstructed', 'unspecified')),
	CONSTRAINT "measurements_value_positive" CHECK ("measurements"."value" > 0),
	CONSTRAINT "measurements_uncertainty_nonnegative" CHECK ("measurements"."uncertainty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "numerical_patterns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"claim_id" uuid,
	"title" text NOT NULL,
	"numerator" jsonb NOT NULL,
	"denominator" jsonb NOT NULL,
	"target" double precision NOT NULL,
	CONSTRAINT "numerical_patterns_slug_unique" UNIQUE("slug"),
	CONSTRAINT "numerical_patterns_slug_format" CHECK ("numerical_patterns"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "numerical_patterns_evidence_when_verified" CHECK ("numerical_patterns"."unverified" OR cardinality("numerical_patterns"."evidence_ids") > 0),
	CONSTRAINT "numerical_patterns_target_positive" CHECK ("numerical_patterns"."target" > 0)
);
--> statement-breakpoint
CREATE TABLE "proponents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	CONSTRAINT "proponents_slug_unique" UNIQUE("slug"),
	CONSTRAINT "proponents_slug_format" CHECK ("proponents"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "proponents_evidence_when_verified" CHECK ("proponents"."unverified" OR cardinality("proponents"."evidence_ids") > 0),
	CONSTRAINT "proponents_kind_check" CHECK (kind IN ('person', 'institution'))
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"title" text NOT NULL,
	"agreements" text[] DEFAULT '{}'::text[] NOT NULL,
	"differences" text[] DEFAULT '{}'::text[] NOT NULL,
	"what_would_settle_it" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "questions_slug_unique" UNIQUE("slug"),
	CONSTRAINT "questions_slug_format" CHECK ("questions"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "questions_evidence_when_verified" CHECK ("questions"."unverified" OR cardinality("questions"."evidence_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "reference_quantities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"value" double precision NOT NULL,
	"definition" text NOT NULL,
	CONSTRAINT "reference_quantities_slug_unique" UNIQUE("slug"),
	CONSTRAINT "reference_quantities_slug_format" CHECK ("reference_quantities"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "reference_quantities_evidence_when_verified" CHECK ("reference_quantities"."unverified" OR cardinality("reference_quantities"."evidence_ids") > 0),
	CONSTRAINT "reference_quantities_value_positive" CHECK ("reference_quantities"."value" > 0)
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"region" text NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"elevation_m" double precision,
	"summary" text NOT NULL,
	"theme" text NOT NULL,
	CONSTRAINT "sites_slug_unique" UNIQUE("slug"),
	CONSTRAINT "sites_slug_format" CHECK ("sites"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "sites_evidence_when_verified" CHECK ("sites"."unverified" OR cardinality("sites"."evidence_ids") > 0),
	CONSTRAINT "sites_theme_check" CHECK (theme IN ('neutral', 'egypt')),
	CONSTRAINT "sites_coordinates_range" CHECK ("sites"."lat" BETWEEN -90 AND 90 AND "sites"."lon" BETWEEN -180 AND 180)
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"title" text NOT NULL,
	"authors" text[] DEFAULT '{}'::text[] NOT NULL,
	"publisher" text,
	"url" text,
	"year" integer,
	"type" text NOT NULL,
	"license" text,
	"retrieved_at" timestamp with time zone,
	"content_hash" text,
	"snapshot_url" text,
	CONSTRAINT "sources_slug_unique" UNIQUE("slug"),
	CONSTRAINT "sources_slug_format" CHECK ("sources"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "sources_evidence_when_verified" CHECK ("sources"."unverified" OR cardinality("sources"."evidence_ids") > 0),
	CONSTRAINT "sources_type_check" CHECK (type IN ('journal', 'book', 'museum', 'database', 'web', 'podcast', 'video', 'other'))
);
--> statement-breakpoint
CREATE TABLE "structures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text,
	CONSTRAINT "structures_slug_unique" UNIQUE("slug"),
	CONSTRAINT "structures_slug_format" CHECK ("structures"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "structures_evidence_when_verified" CHECK ("structures"."unverified" OR cardinality("structures"."evidence_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "timeline_event_sources" (
	"event_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "timeline_event_sources_event_id_source_id_pk" PRIMARY KEY("event_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "timeline_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"unverified" boolean DEFAULT true NOT NULL,
	"note" text,
	"evidence_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" uuid NOT NULL,
	"structure_id" uuid,
	"title" text NOT NULL,
	"start_year" integer NOT NULL,
	"end_year" integer NOT NULL,
	"precision" text NOT NULL,
	"passage" text,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "timeline_events_slug_unique" UNIQUE("slug"),
	CONSTRAINT "timeline_events_slug_format" CHECK ("timeline_events"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "timeline_events_evidence_when_verified" CHECK ("timeline_events"."unverified" OR cardinality("timeline_events"."evidence_ids") > 0),
	CONSTRAINT "timeline_events_range" CHECK ("timeline_events"."end_year" >= "timeline_events"."start_year"),
	CONSTRAINT "timeline_events_precision_check" CHECK (precision IN ('exact', 'decade', 'century', 'approximate')),
	CONSTRAINT "timeline_events_alternatives_array" CHECK (jsonb_typeof("timeline_events"."alternatives") = 'array')
);
--> statement-breakpoint
ALTER TABLE "alignment_hypotheses" ADD CONSTRAINT "alignment_hypotheses_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_hypotheses" ADD CONSTRAINT "alignment_hypotheses_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_hypotheses" ADD CONSTRAINT "alignment_hypotheses_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchors" ADD CONSTRAINT "anchors_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchors" ADD CONSTRAINT "anchors_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_proponents" ADD CONSTRAINT "claim_proponents_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_proponents" ADD CONSTRAINT "claim_proponents_proponent_id_proponents_id_fk" FOREIGN KEY ("proponent_id") REFERENCES "public"."proponents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_sources" ADD CONSTRAINT "claim_sources_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_sources" ADD CONSTRAINT "claim_sources_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_question_id_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_property_measurement_properties_key_fk" FOREIGN KEY ("property") REFERENCES "public"."measurement_properties"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "numerical_patterns" ADD CONSTRAINT "numerical_patterns_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "numerical_patterns" ADD CONSTRAINT "numerical_patterns_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structures" ADD CONSTRAINT "structures_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "structures" ADD CONSTRAINT "structures_parent_id_structures_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_event_sources" ADD CONSTRAINT "timeline_event_sources_event_id_timeline_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."timeline_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_event_sources" ADD CONSTRAINT "timeline_event_sources_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_events" ADD CONSTRAINT "timeline_events_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_events" ADD CONSTRAINT "timeline_events_structure_id_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alignment_hypotheses_site_idx" ON "alignment_hypotheses" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "anchors_site_idx" ON "anchors" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "claim_proponents_proponent_idx" ON "claim_proponents" USING btree ("proponent_id");--> statement-breakpoint
CREATE INDEX "claim_sources_source_idx" ON "claim_sources" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "claims_site_idx" ON "claims" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "evidence_source_idx" ON "evidence" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "measurements_structure_idx" ON "measurements" USING btree ("structure_id");--> statement-breakpoint
CREATE UNIQUE INDEX "measurements_preferred_unique" ON "measurements" USING btree ("structure_id","property","condition") WHERE "measurements"."preferred";--> statement-breakpoint
CREATE INDEX "numerical_patterns_site_idx" ON "numerical_patterns" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "questions_site_idx" ON "questions" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "structures_site_idx" ON "structures" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX "timeline_event_sources_source_idx" ON "timeline_event_sources" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "timeline_events_site_idx" ON "timeline_events" USING btree ("site_id");