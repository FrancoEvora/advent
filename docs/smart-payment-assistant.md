# Simulação por parcela pretendida

O Enterprise e a área dos corretores usam o mesmo componente `ProposalSimulator`. Após selecionar o lote, o cliente pode informar uma parcela mensal pretendida e, opcionalmente, o total disponível para entrada e o valor máximo de cada balão. É possível excluir balões.

O assistente compara composições Flex e Construtor autorizadas pela política do atendimento. O valor inicial é o preço de tabela; descontos, juros, quantidades e datas vêm dos mesmos motores `quoteProposalPlan` e `buildProposalPlan` do simulador manual. Safra e pagamento à vista continuam na seleção manual, pois não têm mensalidades para comparar com a meta. As alternativas automáticas usam Price; SACOC continua disponível manualmente no Flex.

A busca trabalha com percentuais em passos de 0,01 ponto percentual. Ela prioriza preservar a entrada, obter uma composição sem balões e reduzir o prazo total. Sem limite informado, a alternativa de prazo reduzido considera até dez pontos percentuais adicionais do preço-base sobre a entrada da primeira opção, apenas como proposta explícita. Outras composições distintas completam até três opções. Não há promessa de ótimo global ou de três opções quando as regras não permitirem.

A meta é comparada ao maior total mensal regular, incluindo as parcelas das obras. Entrada e balões têm limites próprios e aparecem nos cartões, junto com o maior desembolso em um mês, juros, total e datas. O limite da entrada considera o valor efetivamente pago; o dos balões inclui juros. A correção futura pelo indexador não é projetada.

Escolher uma opção preenche modalidade, preço de tabela, percentuais, prazos e datas. O fluxo existente de conferência, PDF, submissão e aprovação é mantido. A seleção não envia propostas nem reserva lotes. Mudanças no lote, atendimento, preço de tabela, política, data ou restrições invalidam as sugestões anteriores. Uma meta inviável recebe indicação explícita e, quando houver, a composição mais próxima encontrada.

## Validação

- Testes numéricos de juros, descontos, limites, prazo, políticas indisponíveis e metas inviáveis.
- Testes dos componentes reais verificam que a seleção reproduz todos os valores e datas dos documentos de corretores e administradores.
- Nove cenários de Flex e Construtor foram comparados, somente por leitura, com o cálculo canônico do servidor usando a política Solaris vigente em 09/12/2026: todos os cronogramas coincidiram exatamente.
- O teste `tests/smart-payment-browser.mjs` usa APIs inteiramente simuladas e verifica seleção, ausência de submissão automática e larguras de 390 e 320 pixels. Requer Playwright e um build local.
