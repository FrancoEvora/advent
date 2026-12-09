import { methodLabels, type AmortizationMethod, type PaymentRow } from "./broker-payment-plan";
import { proposalCorrectionDescription } from "./proposal-correction";
import { proposalPlanLabel, type ProposalPlanCode } from "./proposal-plans";
import { isAnnualSafraProposal, isCashProposal, proposalFinancingStartDescription, proposalDiscountDescription, proposalInstallmentLabel, savedBalloonCharges, savedProposalPricing } from "./proposal-payment-label";

export type BrokerProposalDocument = {
  customer_name: string; project_name: string; unit_code: string; area: number;
  proposal_number?: string; list_price?: number; sale_price: number; down_payment: number; balloon_total: number;
  monthly_interest_rate: number; indexer: string | null; amortization_method: AmortizationMethod;
  commercial_plan?: ProposalPlanCode; plan_terms?: Record<string, unknown>;
  payment_plan: PaymentRow[]; conditions_text?: string | null;
};

export async function createBrokerProposalPdf(doc: BrokerProposalDocument, simplified = false): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle("Proposta para simples conferência - Évora Urbanismo");
  pdf.setAuthor("Évora Urbanismo");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.23, 0.29), green = rgb(0.35, 0.49, 0.18);
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  // Standard PDF fonts cover Latin names. Replace unsupported glyphs rather than failing the download.
  const clean = (text: string) => Array.from(text.normalize("NFC")).map(char => { try { regular.encodeText(char); return char; } catch { return "?"; } }).join("");
  let page = pdf.addPage([595.28, 841.89]);
  let y = 0;
  function header() {
    page.drawText("ÉVORA URBANISMO", { x: 42, y: 794, size: 17, font: bold, color: ink });
    page.drawText(simplified ? "SUA PROPOSTA | RESUMO COMERCIAL" : "PROPOSTA PARA SIMPLES CONFERÊNCIA", { x: 42, y: 771, size: 11, font: bold, color: green });
    page.drawLine({ start: { x: 42, y: 756 }, end: { x: 553, y: 756 }, color: green, thickness: 2 });
    y = 733;
  }
  function ensure(height: number) { if (y - height < 63) { page = pdf.addPage([595.28, 841.89]); header(); } }
  function line(text: string, strong = false, size = 10) {
    const font = strong ? bold : regular;
    const draw = (value: string) => { ensure(size + 7); page.drawText(value, { x: 42, y, size, font, color: ink }); y -= size + 7; };
    for (const paragraph of clean(text).split("\n")) {
      let buffer = "";
      for (const word of paragraph.split(/\s+/)) {
        const candidate = buffer ? buffer + " " + word : word;
        if (font.widthOfTextAtSize(candidate, size) <= 505) { buffer = candidate; continue; }
        if (buffer) draw(buffer);
        buffer = "";
        for (const char of word) {
          if (font.widthOfTextAtSize(buffer + char, size) > 505) { draw(buffer); buffer = ""; }
          buffer += char;
        }
      }
      draw(buffer);
    }
  }
  header();
  if (simplified) {
    line(doc.project_name, true, 20);
    line(`Preparada para ${doc.customer_name}`, false, 12);
    line(`${doc.unit_code} | ${doc.area} m² | ${proposalPlanLabel(doc.commercial_plan)}`, true, 12);
    y -= 12;
    page.drawRectangle({ x: 36, y: y - 48, width: 523, height: 65, color: rgb(0.94, 0.96, 0.92) });
    line("VALOR DO IMÓVEL", true, 10);
    line(money.format(doc.sale_price), true, 23);
    y -= 22;
    const date = (value: string) => value.split("-").reverse().join("/");
    const rows = (type: string) => doc.payment_plan.filter(row => row.installment_type === type).sort((a,b) => a.due_date.localeCompare(b.due_date));
    const section = (title: string, values: PaymentRow[]) => {
      if (!values.length) return;
      ensure(90); line(title.toUpperCase(), true, 12);
      const amounts = values.map(row => Number(row.amount));
      const min = Math.min(...amounts), max = Math.max(...amounts);
      line(min === max ? `${values.length} × ${money.format(min)}` : `${values.length} parcelas de ${money.format(min)} a ${money.format(max)}`, true, 16);
      line(`Primeiro vencimento: ${date(values[0].due_date)} | Último: ${date(values.at(-1)!.due_date)}`, false, 9);
      y -= 12;
    };
    if (isCashProposal(doc)) section("Pagamento à vista", rows("entrada"));
    else {
      line(`Entrada total: ${money.format(doc.down_payment)}`, true, 13);
      if (!rows("entrada").length) line("Sem entrada.");
      section("Pagamento da entrada", rows("entrada"));
      section("Durante as obras", rows("reforco"));
      section(doc.amortization_method === "sacoc" ? "Mensalidades crescentes · SACOC" : "Parcelamento mensal", rows("mensal"));
      const balloons = rows("balao");
      if (balloons.length) {
        line("BALÕES", true, 12);
        for (const row of balloons) line(`${date(row.due_date)} — ${money.format(row.amount)}`, true, 11);
        y -= 10;
      } else line("Sem balões.");
      line(`Juros do financiamento: ${(doc.monthly_interest_rate * 100).toLocaleString("pt-BR")}% ao mês.`, false, 9);
      line(`Correção: ${proposalCorrectionDescription(doc.indexer)}`, true, 10);
      line("Valores antes das correções futuras pelo índice contratado. Balões apresentados pelos valores do cronograma, incluindo juros quando aplicáveis.", false, 9);
    }
    y -= 12;
    if (doc.conditions_text) line(doc.conditions_text, false, 9);
    line("Condições sujeitas à disponibilidade, aprovação e formalização. Este resumo não constitui contrato, aceite ou reserva.", false, 9);
    return pdf.save();
  }
  line(doc.proposal_number ? `Referência: ${doc.proposal_number}` : "Simulação não encaminhada para aprovação", true);
  line(`Lead: ${doc.customer_name}`, true, 12);
  line(`Empreendimento: ${doc.project_name}`);
  line(`Lote: ${doc.unit_code}  |  Área: ${doc.area} m²`);
  line(`Modalidade: ${proposalPlanLabel(doc.commercial_plan)}`, true);
  const pricing = savedProposalPricing(doc), balloonCharges = savedBalloonCharges(doc), discountDescription = proposalDiscountDescription(doc);
  if (pricing) {
    line(`Preço-base: ${money.format(pricing.base_amount)}`);
    line(`${pricing.entry_discount_version ? "Desconto total das etapas" : doc.commercial_plan === "investidor" ? "Desconto nas obras" : "Desconto do plano"}: ${money.format(pricing.discount_amount)}`);
    line(`Valor líquido do imóvel: ${money.format(pricing.net_amount)}`, true, 12);
    if (pricing.entry_discount_version) line(`Entrada antes do desconto: ${money.format(pricing.entry_base_amount || 0)}. Desconto na entrada: ${money.format(pricing.entry_discount_amount || 0)}. Entrada a pagar: ${money.format(pricing.entry_net_amount || 0)}.`);
    if (discountDescription) line(discountDescription);
  } else line(`Valor do imóvel: ${money.format(doc.sale_price)}`, true, 12);
  const financingDescription = proposalFinancingStartDescription(doc);
  if (financingDescription) line(financingDescription, true);
  const investor = doc.commercial_plan === "investidor";
  const annualSafra = isAnnualSafraProposal(doc);
  const cash = isCashProposal(doc);
  const entryRows = doc.payment_plan.filter(row => row.installment_type === "entrada");
  const annualBalloons = doc.payment_plan.filter(row => row.installment_type === "balao");
  const construction = doc.payment_plan.filter(row => row.installment_type === "reforco");
  const constructionTotal = investor ? Number(pricing?.construction_net_amount ?? doc.plan_terms?.construction_total ?? construction.reduce((sum, row) => sum + row.amount, 0) + doc.balloon_total) : 0;
  if (!cash) line(`${annualSafra && entryRows.length === 1 ? "Entrada à vista" : "Entrada"}: ${money.format(doc.down_payment)}`);
  if (investor) {
    if (pricing) line(`Obras antes do desconto: ${money.format(pricing.construction_base_amount)}. Desconto: ${money.format(pricing.construction_discount_amount)}.`);
    line(`Durante as obras: ${money.format(constructionTotal)} sem juros${doc.balloon_total > 0 ? `, incluindo ${money.format(doc.balloon_total)} em balões` : ""}.`, true);
    if (construction.length) line(construction.length === 1 ? `1 parcela de obras de ${money.format(construction[0].amount)}.` : `${construction.length} parcelas de obras: primeira ${money.format(construction[0].amount)}; última ${money.format(construction.at(-1)!.amount)}.`);
    line(`Saldo a financiar após as obras: ${money.format(doc.sale_price - doc.down_payment - constructionTotal)}`, true);
  } else if (cash) {
    line(`Pagamento único à vista: ${money.format(doc.sale_price)}, sem juros.`, true);
  } else if (annualSafra) {
    line(annualBalloons.length ? `Saldo em ${annualBalloons.length} ${annualBalloons.length === 1 ? "balão anual" : "balões anuais"}: ${money.format(doc.balloon_total)}, sem juros.` : "Pagamento integral na entrada, sem juros.", true);
  } else if (balloonCharges) {
    line(`Capital dos balões: ${money.format(balloonCharges.principal)}`);
    line(`Juros dos balões: ${money.format(balloonCharges.interest)}`);
    line(`Total dos balões com juros: ${money.format(balloonCharges.total)}`, true);
  } else {
    line(`Balões nominais${doc.commercial_plan === "safra" ? " de safra" : ""}: ${money.format(doc.balloon_total)}`);
  }
  if (!annualSafra && !cash) {
    line(`Sistema: ${methodLabels[doc.amortization_method]}`, true);
    line(`Taxa de juros mensal: ${(doc.monthly_interest_rate * 100).toLocaleString("pt-BR", { maximumFractionDigits: 5 })}%`);
  }
  if (!cash) line(`Índice de correção monetária: ${proposalCorrectionDescription(doc.indexer)}`, true);
  const monthly = doc.payment_plan.filter(row => row.installment_type === "mensal");
  if (monthly.length) line(`${monthly.length} mensais${investor ? " do saldo" : ""}: primeira ${money.format(monthly[0].amount)}; última ${money.format(monthly.at(-1)!.amount)}.`);
  if (!annualSafra && !cash) line(doc.amortization_method === "sacoc" ? "Gradiente: parcela k = (saldo da série mensal / número de parcelas) × (1 + taxa mensal)^k, com k iniciando em 1." : "Price: prestações mensais constantes, calculadas pela equivalência financeira à taxa mensal informada.");
  line(cash ? "Pagamento integral em uma única parcela, sem juros e sem correção monetária." : annualSafra ? `Plano Safra: ${annualBalloons.length ? `entrada${entryRows.length <= 1 ? " à vista" : " conforme o cronograma"} e saldo em balões anuais` : "pagamento integral na entrada"}, sem juros${entryRows.length <= 1 ? " e sem parcelas mensais" : ""}. Os valores são nominais; a correção monetária pelo índice informado permanece aplicável e sua variação futura não está projetada.` : investor ? `Entrada e obras sem juros. Os balões integram o total das obras e não aumentam o saldo financiado. ${doc.plan_terms?.construction_start_rule === "after_entry" ? "As parcelas de obras começam após a última entrada; o saldo financiado, após a última parcela de obras." : "Confira no cronograma os vencimentos e a eventual coincidência entre entrada e obras."} Correções futuras pelo indexador não estão projetadas.` : balloonCharges ? "Os balões seguem a mesma taxa mensal do financiamento, com juros compostos até cada vencimento. Os valores de capital e juros estão discriminados no cronograma. A correção monetária pelo índice informado é separada dos juros e sua variação futura não está projetada." : financingDescription ? "Entrada sem juros; mensais iniciadas em 30 dias, sem carência adicional. Correções futuras pelo indexador não estão projetadas." : "A entrada segue sua própria taxa e frequência. Balões são nominais. Correções futuras pelo indexador não estão projetadas. A carência apenas posterga datas, sem juros adicionais de carência.");
  line("Somente conferência. Não constitui aceite, contrato ou confirmação de reserva. A contratação depende da aprovação da Diretoria, da disponibilidade do lote e da formalização das condições.", true);
  if (doc.conditions_text) { y -= 6; line("Condições solicitadas", true); line(doc.conditions_text); }
  y -= 8; line(`Total nominal do cronograma: ${money.format(doc.payment_plan.reduce((sum, row) => sum + Number(row.amount), 0))}`, true);
  line("CRONOGRAMA DE PAGAMENTOS", true, 12);
  let tablePage = -1;
  for (const row of [...doc.payment_plan].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.installment_number - b.installment_number)) {
    const rowCharges = row.principal_amount != null && row.interest_amount != null;
    ensure(rowCharges ? 58 : 42);
    if (tablePage !== pdf.getPageCount()) {
      for (const [value, x] of [["Nº", 42], ["Tipo", 110], ["Vencimento", 245], ["Valor", 405]] as const) page.drawText(value, { x, y, size: 10, font: bold, color: ink });
      y -= 20; tablePage = pdf.getPageCount();
    }
    const date = row.due_date.split("-").reverse().join("/");
    for (const [value, x] of [[String(row.installment_number), 42], [proposalInstallmentLabel(row.installment_type, doc.commercial_plan), 110], [date, 245], [money.format(row.amount), 405]] as const) page.drawText(value, { x, y, size: 10, font: regular, color: ink });
    y -= 20;
    if (rowCharges) {
      page.drawText(`Capital: ${money.format(Number(row.principal_amount))}  |  Juros: ${money.format(Number(row.interest_amount))}`, { x: 110, y, size: 9, font: regular, color: ink });
      y -= 17;
    }
  }
  pdf.getPages().forEach((item, index) => {
    item.drawText(`CONFERÊNCIA - SEM ACEITE  |  ${index + 1}/${pdf.getPageCount()}`, { x: 42, y: 34, size: 9, font: bold, color: green });
  });
  return pdf.save();
}
