export function proposalInstallmentLabel(type: string, commercialPlan?: string | null): string {
  if (commercialPlan === "investidor") {
    if (type === "reforco") return "Obras";
    if (type === "mensal") return "Saldo mensal";
    if (type === "balao") return "Balão de obras";
  }
  if (commercialPlan === "safra" && type === "balao") return "Balão de safra";
  return ({ entrada: "Entrada", mensal: "Mensal", balao: "Balão", reforco: "Reforço", taxa: "Taxa" } as Record<string, string>)[type] || type;
}
