"use client";

import { useState } from "react";
import { suggestSmartPayments, type SmartPaymentAlternative, type SmartPaymentPolicy, type SmartPaymentResult } from "@/lib/smart-payment";
import { proposalPlanLabel } from "@/lib/proposal-plans";
import { percentLabel } from "@/lib/commercial-policy";
import { CurrencyInput } from "../crm-v5/sales/currency-input";
import { money } from "./broker-format";
import styles from "./smart-payment-assistant.module.css";

const dateLabel = (value: string) => value.split("-").reverse().join("/");
export function SmartPaymentAssistant({ policy, baseAmount, date, disabled, onApply }: {
  policy: SmartPaymentPolicy | undefined; baseAmount: number; date: string; disabled: boolean;
  onApply: (alternative: SmartPaymentAlternative) => void;
}) {
  const [target, setTarget] = useState(0);
  const [limitEntry, setLimitEntry] = useState(false);
  const [entry, setEntry] = useState(0);
  const [allowBalloons, setAllowBalloons] = useState(true);
  const [limitBalloon, setLimitBalloon] = useState(false);
  const [balloon, setBalloon] = useState(0);
  const [saved, setSaved] = useState<{ signature: string; result: SmartPaymentResult } | null>(null);
  const [applied, setApplied] = useState("");
  const request = { policy, baseAmount, date, targetMonthly: target, allowBalloons,
    maxEntryTotal: limitEntry ? entry : undefined, maxBalloonPayment: allowBalloons && limitBalloon ? balloon : undefined };
  const signature = JSON.stringify(request);
  const result = saved?.signature === signature ? saved.result : null;
  function generate() { setApplied(""); setSaved({ signature, result: suggestSmartPayments(request) }); }

  return <fieldset className={styles.assistant} disabled={disabled} aria-label="Simulação inteligente por parcela"
    onKeyDown={event => { if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); generate(); } }}>
    <legend>Simulação inteligente</legend>
    <h3>Qual parcela cabe no orçamento?</h3>
    <p>Informe a meta mensal para comparar até três composições de entrada, prazo e reforços, conforme a política deste atendimento. O cálculo parte do valor de tabela do lote, com os descontos oficiais de cada plano.</p>
    <label className={styles.target}>Parcela mensal pretendida<CurrencyInput name="smart_target_monthly" value={target} onValueChange={setTarget} /></label>
    <details className={styles.limits}><summary>Ajustar entrada e reforços disponíveis</summary>
      <label className={styles.toggle}><input type="checkbox" checked={limitEntry} onChange={event => setLimitEntry(event.target.checked)} />Limitar o valor total da entrada</label>
      {limitEntry && <label>Entrada total disponível<CurrencyInput name="smart_entry_limit" value={entry} onValueChange={setEntry} /><small>Limite do total a pagar, incluindo eventual parcelamento da entrada.</small></label>}
      <label className={styles.toggle}><input type="checkbox" checked={allowBalloons} onChange={event => setAllowBalloons(event.target.checked)} />Considerar também opções com balões</label>
      {allowBalloons && <><label className={styles.toggle}><input type="checkbox" checked={limitBalloon} onChange={event => setLimitBalloon(event.target.checked)} />Limitar o valor de cada balão</label>
        {limitBalloon && <label>Valor máximo de cada balão<CurrencyInput name="smart_balloon_limit" value={balloon} onValueChange={setBalloon} /><small>Limite com os juros previstos, antes da correção monetária futura.</small></label>}</>}
    </details>
    <p className={styles.note}>Sem limites informados, a entrada e os balões serão valores propostos para sua avaliação.</p>
    <button type="button" className={styles.generate} onClick={generate}>Encontrar alternativas</button>
    {!policy && <p>Selecione um lote com política comercial vigente.</p>}
    <div aria-live="polite" aria-atomic="true">{result && <p className={styles.result}>{result.message}</p>}{applied && result && <p role="status">{applied}</p>}</div>
    {result && result.alternatives.length > 0 && <>
      <div className={styles.options}>{result.alternatives.map((option, index) => <article key={index} className={styles.option} data-compatible={option.meetsTarget}>
        <header><small>ALTERNATIVA {index + 1} · {proposalPlanLabel(option.commercialPlan)}</small><h4>{option.title}</h4></header>
        <div className={styles.highlight}><span>Maior parcela mensal regular</span><strong>{money.format(option.recurringMaximum)}</strong>
          <small>{option.meetsTarget ? `Dentro da meta de ${money.format(target)}` : `${money.format(option.recurringMaximum - target)} acima da meta`}</small></div>
        <dl>
          <div><dt>Entrada total a pagar</dt><dd>{money.format(option.entryTotal)}</dd></div>
          <div><dt>Pagamento da entrada</dt><dd>{option.entryTotal ? `${option.downCount}x de até ${money.format(option.entryMaximum)}` : "Sem entrada"}</dd></div>
          {option.input.commercialQuote?.entry_discount_amount ? <div><dt>Desconto na entrada</dt><dd>{money.format(option.input.commercialQuote.entry_discount_amount)}</dd></div> : null}
          {option.commercialPlan === "investidor" && <div><dt>Durante as obras</dt><dd>{option.constructionCount}x de até {money.format(option.constructionMaximum)}</dd></div>}
          <div><dt>{option.commercialPlan === "investidor" ? "Financiamento após as obras" : "Mensais"}</dt><dd>{option.months}x de {money.format(option.monthly)}</dd></div>
          <div><dt>Primeira mensal do saldo</dt><dd>{dateLabel(option.rows.find(row => row.installment_type === "mensal")!.due_date)}</dd></div>
          <div><dt>Balões com juros</dt><dd>{option.balloonCount ? `${option.balloonCount}x de até ${money.format(option.balloonMaximum)}` : "Sem balões"}</dd></div>
          <div><dt>Maior desembolso em um mês</dt><dd>{money.format(option.peakMonth)}</dd></div>
          <div><dt>Último pagamento</dt><dd>{dateLabel(option.lastDue)}</dd></div>
          <div><dt>Juros do saldo</dt><dd>{percentLabel(option.input.monthlyRate)} a.m.</dd></div>
          <div><dt>Total com juros, antes do índice</dt><dd>{money.format(option.total)}</dd></div>
        </dl>
        {option.balloonCount > 0 && <details><summary>Conferir valores e datas dos balões</summary><ul>{option.rows.filter(row => row.installment_type === "balao").map(row => <li key={row.installment_number}>{dateLabel(row.due_date)} · {money.format(row.amount)}</li>)}</ul></details>}
        <button type="button" onClick={() => { onApply(option); setApplied(`Alternativa ${index + 1} aplicada. Confira o resumo e o cronograma antes de encaminhar.`); }}>Usar esta alternativa</button>
      </article>)}</div>
      <p className={styles.note}>A meta considera as mensalidades do saldo e das obras. Entrada e balões são compromissos adicionais, apresentados acima. Valores sem a variação futura de {policy?.indexer || "eventual índice contratado"}. A escolha preenche o simulador; o envio da proposta continua sujeito à aprovação.</p>
    </>}
  </fieldset>;
}
