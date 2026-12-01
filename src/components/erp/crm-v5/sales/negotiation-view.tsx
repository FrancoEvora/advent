"use client";
import {interestTiers,percentLabel} from "@/lib/commercial-policy";
import {FormEvent,useRef,useState} from "react";
import {getSupabase} from "@/lib/supabase";
import type {ErpData} from "../../types";
import type {NegotiationPolicy,SalesData} from "./types";
import {brl} from "./utils";
import {CurrencyInput} from "./currency-input";
import {ProposalModalV52} from "./proposal-modal-v52";
import {ProposalPlanPolicyFields,readProposalPlanParameters} from "./plan-policy-fields";

export function NegotiationView({data,sales,reload}:{data:ErpData;sales:SalesData;reload:()=>Promise<void>}){const[project,setProject]=useState(data.projects[0]?.id||"");const[edit,setEdit]=useState<NegotiationPolicy|null|"new">(null);const policy=sales.policies.find(p=>p.project_id===project&&p.active);return <div className="crm5-stack"><section className="crm5-section-header"><div><small>GOVERNANÇA COMERCIAL</small><h2>Negociação e alçadas</h2><p>Parâmetros por empreendimento, simulação e aprovação de condições excepcionais.</p></div><div className="toolbar-actions"><select value={project} onChange={e=>{setProject(e.target.value)}}>{data.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="primary" onClick={()=>setEdit(policy||"new")}>{policy?"Editar política":"Criar política"}</button></div></section>{policy&&<section className="negotiation-policy-grid"><article><small>Entrada mínima</small><strong>{(policy.min_down_payment_pct*100).toFixed(1)}%</strong></article><article><small>Entrada parcelada</small><strong>{policy.allow_down_payment_installments?`até ${policy.max_down_payment_installments}x`:"Não"}</strong></article><article><small>Desconto máximo</small><strong>{(policy.max_discount_pct*100).toFixed(1)}%</strong></article><article><small>Alçada administrativa</small><strong>{(policy.admin_approval_discount_pct*100).toFixed(1)}%</strong></article><article><small>Prazo máximo</small><strong>{policy.max_installments} meses</strong></article><article><small>Parcela mínima</small><strong>{brl.format(Number(policy.min_installment||0))}</strong></article><article><small>Juros mensais</small><strong>{interestTiers(policy).map(tier=>`Até ${tier.max_installments}x: ${percentLabel(tier.monthly_interest_rate)}`).join(" · ")}</strong></article><article><small>Indexador</small><strong>{policy.indexer}</strong></article><article><small>Balões</small><strong>até {(policy.balloon_limit_pct*100).toFixed(0)}%</strong></article><article><small>Reserva</small><strong>{policy.reservation_validity_hours} h</strong></article></section>}<ProposalModalV52 key={project} embedded data={{...data,projects:data.projects.filter(row=>row.id===project)}} sales={sales} close={()=>{}} reload={reload}/>{edit&&<PolicyModal data={data} projectId={project} policy={edit==="new"?null:edit} close={()=>setEdit(null)} reload={reload}/>}</div>}

function PolicyModal({data,projectId,policy,close,reload}:{data:ErpData;projectId:string;policy:NegotiationPolicy|null;close:()=>void;reload:()=>Promise<void>}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const submitting=useRef(false);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(submitting.current)return;
    setError("");
    try {
      const form=new FormData(event.currentTarget);
      const pct=(name:string)=>Number(form.get(name)||0)/100;
      const parameters=readProposalPlanParameters(policy,form);
      const payload={
        organization_id:data.organization.id,project_id:projectId,name:String(form.get("name")||"").trim(),active:true,
        min_down_payment_pct:pct("min_down"),max_discount_pct:pct("max_discount"),admin_approval_discount_pct:pct("admin_discount"),
        max_installments:Number(form.get("max_installments")),min_installment:Number(form.get("min_installment")||0),
        monthly_interest_rate:pct("monthly_rate"),indexer:String(form.get("indexer")||"").trim(),grace_months:Number(form.get("grace_months")||0),
        balloon_limit_pct:pct("balloon_limit"),balloon_frequency_months:Number(form.get("balloon_frequency")),
        proposal_validity_days:Number(form.get("proposal_validity")),reservation_validity_hours:Number(form.get("reservation_validity")),
        allow_down_payment_installments:form.get("allow_down_installments")==="on",max_down_payment_installments:Number(form.get("max_down_installments")),
        down_payment_first_due_days:Number(form.get("down_first_due_days")||0),down_payment_frequency_days:Number(form.get("down_frequency_days")),
        down_payment_interest_rate:pct("down_interest_rate"),require_admin_below_min_price:policy?.require_admin_below_min_price??true,
        allow_custom_schedule:policy?.allow_custom_schedule??true,parameters,...(!policy?{created_by:data.session.user.id}:{}),
      };
      if(!payload.name||!payload.indexer)throw new Error("Preencha o nome da política e o índice de correção.");
      const client=getSupabase();
      if(!client)throw new Error("Serviço indisponível. Tente novamente.");
      submitting.current=true;setBusy(true);
      const result=policy?await client.from("crm_negotiation_parameters").update(payload).eq("id",policy.id):await client.from("crm_negotiation_parameters").insert(payload);
      if(result.error)throw result.error;
      await reload();close();
    } catch(cause) {
      setError(cause instanceof Error?cause.message:(cause as {message?:string})?.message||"Não foi possível salvar a política comercial.");
    } finally {submitting.current=false;setBusy(false);}
  }
  return <div className="modal-backdrop" onMouseDown={()=>{if(!busy)close();}}><form className="modal large crm5-modal" role="dialog" aria-modal="true" aria-labelledby="policy-modal-title" onSubmit={submit} onMouseDown={event=>event.stopPropagation()}>
    <button type="button" className="modal-close" onClick={close} disabled={busy} aria-label="Fechar política">×</button>
    <header><small>POLÍTICA COMERCIAL</small><h2 id="policy-modal-title">{policy?.name||"Nova política de negociação"}</h2></header>
    <fieldset className="form-grid three" disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <label className="span-2">Nome<input name="name" defaultValue={policy?.name||"Política comercial"} required/></label>
      <label>Entrada mínima (%)<input name="min_down" type="number" min="0" max="100" step="0.01" required defaultValue={(policy?.min_down_payment_pct??.2)*100}/></label>
      <label className="checkbox-line"><input name="allow_down_installments" type="checkbox" defaultChecked={policy?.allow_down_payment_installments}/><span>Permitir parcelamento da entrada</span></label>
      <label>Máximo de parcelas da entrada<input name="max_down_installments" type="number" min="1" max="36" step="1" required defaultValue={policy?.max_down_payment_installments??1}/></label>
      <label>1º vencimento da entrada (dias)<input name="down_first_due_days" type="number" min="0" step="1" required defaultValue={policy?.down_payment_first_due_days??0}/></label>
      <label>Frequência da entrada (dias)<input name="down_frequency_days" type="number" min="1" max="365" step="1" required defaultValue={policy?.down_payment_frequency_days??30}/></label>
      <label>Juros da entrada (%)<input name="down_interest_rate" type="number" min="0" max="10" step="0.001" required defaultValue={(policy?.down_payment_interest_rate??0)*100}/></label>
      <label>Desconto máximo (%)<input name="max_discount" type="number" min="0" max="100" step="0.01" required defaultValue={(policy?.max_discount_pct??.05)*100}/></label>
      <label>Alçada administrativa (%)<input name="admin_discount" type="number" min="0" max="100" step="0.01" required defaultValue={(policy?.admin_approval_discount_pct??.03)*100}/></label>
      <label>Prazo máximo<input name="max_installments" type="number" min="1" max="360" step="1" required defaultValue={policy?.max_installments??120}/></label>
      <label>Parcela mínima<CurrencyInput name="min_installment" defaultValue={policy?.min_installment??0}/></label>
      <label>Juros mensais (%)<input name="monthly_rate" type="number" min="0" max="10" step="0.001" required defaultValue={(policy?.monthly_interest_rate??.005)*100}/></label>
      <label>Indexador<input name="indexer" required defaultValue={policy?.indexer||"IPCA"}/></label>
      <label>Carência (meses)<input name="grace_months" type="number" min="0" max="360" step="1" required defaultValue={policy?.grace_months??0}/></label>
      <label>Limite de balões (%)<input name="balloon_limit" type="number" min="0" max="100" step="0.01" required defaultValue={(policy?.balloon_limit_pct??.4)*100}/></label>
      <label>Frequência dos balões (meses)<input name="balloon_frequency" type="number" min="1" max="360" step="1" required defaultValue={policy?.balloon_frequency_months??12}/></label>
      <label>Validade da proposta (dias)<input name="proposal_validity" type="number" min="1" step="1" required defaultValue={policy?.proposal_validity_days??5}/></label>
      <label>Validade da reserva (horas)<input name="reservation_validity" type="number" min="1" step="1" required defaultValue={policy?.reservation_validity_hours??24}/></label>
    </fieldset>
    <ProposalPlanPolicyFields policy={policy} disabled={busy}/>
    {error&&<p className="feedback error" role="alert">{error}</p>}
    <footer><button type="button" onClick={close} disabled={busy}>Cancelar</button><button className="primary" disabled={busy}>{busy?"Salvando…":"Salvar política"}</button></footer>
  </form></div>;
}
