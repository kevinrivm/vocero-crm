CREATE TABLE "automation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"trigger_params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"objective" text,
	"instructions" text,
	"timing" text DEFAULT 'ia' NOT NULL,
	"max_days_ahead" integer DEFAULT 14 NOT NULL,
	"template_id" text,
	"template_vars" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fallback_text" text,
	"con_traspaso_horas" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp,
	"enabled_by" text,
	"origin" text DEFAULT 'propia' NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "automation_con_traspaso_horas_ck" CHECK ("automation"."con_traspaso_horas" is null or "automation"."con_traspaso_horas" between 2 and 23)
);
--> statement-breakpoint
CREATE TABLE "scheduled_followup" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"automation_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"event_key" text NOT NULL,
	"status" text DEFAULT 'juzgando' NOT NULL,
	"due_at" timestamp,
	"seen_inbound_at" timestamp,
	"reason" text,
	"signal" text,
	"signal_kind" text,
	"product" text,
	"planned_text" text,
	"status_reason" text,
	"sent_via" text,
	"message_id" text,
	"last_error" text,
	"attempt_id" text,
	"judge_tokens_in" integer,
	"judge_tokens_out" integer,
	"draft_tokens_in" integer,
	"draft_tokens_out" integer,
	"created_by" text DEFAULT 'motor' NOT NULL,
	"cancelled_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "followup_hours_start" integer DEFAULT 540 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "followup_hours_end" integer DEFAULT 1200 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "followup_days" integer[] DEFAULT '{1,2,3,4,5,6}'::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "followup_max_per_day" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "followup_max_per_week" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "followup_opt_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "followup_opt_out_at" timestamp;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "ai_paused_by_hand_at" timestamp;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation" ADD CONSTRAINT "automation_template_id_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_followup" ADD CONSTRAINT "scheduled_followup_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_followup" ADD CONSTRAINT "scheduled_followup_automation_id_automation_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_followup" ADD CONSTRAINT "scheduled_followup_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_followup" ADD CONSTRAINT "scheduled_followup_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_followup" ADD CONSTRAINT "scheduled_followup_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_org_name_uq" ON "automation" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "automation_org_enabled_idx" ON "automation" USING btree ("organization_id","enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_followup_org_event_uq" ON "scheduled_followup" USING btree ("organization_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_followup_conversation_activo_uq" ON "scheduled_followup" USING btree ("conversation_id") WHERE "scheduled_followup"."status" in ('programado', 'enviando');--> statement-breakpoint
CREATE INDEX "scheduled_followup_status_due_idx" ON "scheduled_followup" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "scheduled_followup_contact_sent_idx" ON "scheduled_followup" USING btree ("organization_id","contact_id","sent_at");--> statement-breakpoint
CREATE INDEX "scheduled_followup_org_status_due_idx" ON "scheduled_followup" USING btree ("organization_id","status","due_at");