CREATE TABLE "claim_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"reception" text NOT NULL,
	"basis" text NOT NULL,
	"previous_reception" text,
	"previous_basis" text,
	"evidence_id" uuid,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"candidate_id" uuid,
	"note" text,
	CONSTRAINT "claim_labels_reception_check" CHECK (reception IN ('consensus', 'debated', 'minority', 'unassessed', 'withdrawn')),
	CONSTRAINT "claim_labels_basis_check" CHECK (basis IN ('measured', 'documented', 'inferred', 'numerical_pattern', 'hypothesis')),
	CONSTRAINT "claim_labels_previous_reception_check" CHECK (previous_reception IN ('consensus', 'debated', 'minority', 'unassessed', 'withdrawn')),
	CONSTRAINT "claim_labels_previous_basis_check" CHECK (previous_basis IN ('measured', 'documented', 'inferred', 'numerical_pattern', 'hypothesis'))
);
--> statement-breakpoint
ALTER TABLE "extraction_candidates" ADD COLUMN "promoted_evidence_id" uuid;--> statement-breakpoint
ALTER TABLE "claim_labels" ADD CONSTRAINT "claim_labels_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_labels" ADD CONSTRAINT "claim_labels_evidence_id_evidence_id_fk" FOREIGN KEY ("evidence_id") REFERENCES "public"."evidence"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_labels" ADD CONSTRAINT "claim_labels_candidate_id_extraction_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."extraction_candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claim_labels_claim_idx" ON "claim_labels" USING btree ("claim_id","set_at");--> statement-breakpoint
ALTER TABLE "extraction_candidates" ADD CONSTRAINT "extraction_candidates_promoted_evidence_id_evidence_id_fk" FOREIGN KEY ("promoted_evidence_id") REFERENCES "public"."evidence"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_candidates" ADD CONSTRAINT "extraction_candidates_evidence_when_promoted" CHECK ("extraction_candidates"."promoted_evidence_id" IS NULL OR "extraction_candidates"."promoted_record_id" IS NOT NULL);