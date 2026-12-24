CREATE TABLE "team_alert" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"kind" text NOT NULL,
	"event_key" text NOT NULL,
	"phone" text NOT NULL,
	"params" jsonb NOT NULL,
	"status" text DEFAULT 'pendiente' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"wa_message_id" text,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "team_alert_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp,
	"phones" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"template_id" text,
	"on_handoff" boolean DEFAULT true NOT NULL,
	"on_waiting" boolean DEFAULT true NOT NULL,
	"on_booking" boolean DEFAULT true NOT NULL,
	"include_excerpt" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_alert" ADD CONSTRAINT "team_alert_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_alert" ADD CONSTRAINT "team_alert_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_alert_settings" ADD CONSTRAINT "team_alert_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_alert_settings" ADD CONSTRAINT "team_alert_settings_template_id_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_alert_event_phone_uq" ON "team_alert" USING btree ("organization_id","event_key","phone");--> statement-breakpoint
CREATE INDEX "team_alert_org_created_idx" ON "team_alert" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "team_alert_wa_message_idx" ON "team_alert" USING btree ("organization_id","wa_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_alert_settings_org_uq" ON "team_alert_settings" USING btree ("organization_id");