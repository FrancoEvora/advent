"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { getSupabase } from "@/lib/supabase";
import { normalizePhoneE164 } from "@/lib/integrations/meta/lead-normalization";
import type { BrokerData } from "./load-broker-data";
import styles from "./broker-workspace.module.css";

export type BrokerLeadCreated = { id: string; created: boolean };

export function BrokerLeadModal({ loaded, close, done }: {
  loaded: BrokerData;
  close: () => void;
  done: (result: BrokerLeadCreated) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const saved = useRef(false);
  const request = useRef<{ id: string; signature: string } | null>(null);
  const projects = loaded.data.projects.filter(project => project.active !== false);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    formRef.current?.querySelector<HTMLInputElement>("[name=person_name]")?.focus();
    return () => { if (!saved.current) previous?.focus(); };
  }, []);

  function keyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Escape") { event.preventDefault(); if (!saving.current) close(); }
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']"));
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || saved.current) return;
    setError("");
    const form = new FormData(event.currentTarget);
    const name = String(form.get("person_name") || "").trim().replace(/\s+/g, " ");
    const phone = String(form.get("phone") || "").trim();
    const email = String(form.get("email") || "").trim().toLowerCase();
    const projectId = String(form.get("project_id") || "");
    if (name.length < 2 || name.length > 180) { setError("Informe o nome do cliente, com 2 a 180 caracteres."); return; }
    if (phone.length > 50 || !/^[+\d\s().-]+$/.test(phone) || !normalizePhoneE164(phone)) {
      setError("Informe um telefone válido com DDD. Para números internacionais, inclua o código do país."); return;
    }
    if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) { setError("Confira o e-mail informado ou deixe esse campo em branco."); return; }
    if (!projects.some(project => project.id === projectId)) { setError("Selecione um empreendimento disponível para seu atendimento."); return; }
    const client = getSupabase();
    if (!client) { setError("Serviço indisponível. Tente novamente em instantes."); return; }
    const payload = { p_organization_id: loaded.data.membership.organization_id, p_project_id: projectId, p_person_name: name, p_phone: phone, p_email: email || null };
    const signature = JSON.stringify(payload);
    if (request.current?.signature !== signature) request.current = { id: crypto.randomUUID(), signature };
    saving.current = true; setBusy(true);
    try {
      const result = await client.rpc("create_broker_lead", { ...payload, p_request_id: request.current.id });
      if (result.error) throw result.error;
      if (!result.data || typeof result.data.id !== "string" || typeof result.data.created !== "boolean") {
        throw new Error("Não foi possível confirmar o cadastro. Tente novamente para verificar o mesmo envio.");
      }
      saved.current = true;
      await done({ id: result.data.id, created: result.data.created });
    } catch (cause) {
      setError((cause as { message?: string })?.message || "Não foi possível cadastrar o lead. Confira sua conexão e tente novamente.");
    } finally { saving.current = false; setBusy(false); }
  }

  return <div className="modal-backdrop"><form ref={formRef} className={`modal ${styles.detail} ${styles.leadModal}`} role="dialog" aria-modal="true" aria-labelledby="broker-lead-title" aria-describedby="broker-lead-description" aria-busy={busy} onSubmit={save} onKeyDown={keyDown}>
    <button type="button" className="modal-close" aria-label="Fechar cadastro de lead" disabled={busy} onClick={close}>×</button>
    <header><small>MINHA CARTEIRA</small><h2 id="broker-lead-title">Novo lead</h2><p id="broker-lead-description">Cadastre o cliente para iniciar o atendimento e preparar propostas.</p></header>
    <div className={styles.leadOwner}><span>Corretor responsável</span><strong>{loaded.data.profile?.full_name || "Você"}</strong><small>O lead fica vinculado automaticamente a você.</small></div>
    <fieldset disabled={busy} className={styles.formGrid}>
      <label className={styles.leadFullWidth}>Nome do cliente<input name="person_name" autoComplete="name" required minLength={2} maxLength={180} placeholder="Nome completo" /></label>
      <label>Telefone / WhatsApp<input name="phone" type="tel" autoComplete="tel" required maxLength={50} placeholder="(00) 00000-0000" /><small>Inclua o DDD ou o código do país.</small></label>
      <label>E-mail (opcional)<input name="email" type="email" autoComplete="email" maxLength={254} placeholder="cliente@exemplo.com" /></label>
      <label className={styles.leadFullWidth}>Empreendimento<select name="project_id" required defaultValue={projects.length === 1 ? projects[0].id : ""}><option value="">Selecione o empreendimento</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
    </fieldset>
    {!projects.length && <p className="feedback" role="status">Nenhum empreendimento está disponível para cadastro. Solicite a liberação à equipe comercial.</p>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    <footer className={styles.actions}><button type="button" disabled={busy} onClick={close}>Cancelar</button><button type="submit" className="primary" disabled={busy || !projects.length}>{busy ? "Cadastrando…" : "Cadastrar lead"}</button></footer>
  </form></div>;
}
