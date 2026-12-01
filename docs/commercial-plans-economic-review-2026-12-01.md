# Planos comerciais — revisão de 1º de dezembro de 2026

## Entrada Flex e Construtor — desconto autorizado

A entrada utiliza a mesma escala nos dois planos, sem juros:

| Parcelas | Desconto somente sobre a entrada-base |
| ---: | ---: |
| 1 | 10% |
| 2 | 8% |
| 3 | 6% |
| 4 | 4% |
| 5 | 2% |
| 6 | 0% |

O percentual da entrada incide sobre o preço-base. Calcula-se a entrada-base em centavos e aplica-se o desconto uma única vez. A entrada líquida e o preço da venda são reduzidos pelo mesmo valor; o principal do saldo não aumenta. No Flex, o principal dos balões continua calculado sobre o preço-base e mantém juros de 0,60% a.m. No Construtor, somam-se os descontos da entrada e das obras, sobre as respectivas etapas, mantendo o saldo-base de 70%.

Exemplo: preço-base R$ 400.000 e entrada-base de R$ 40.000. Em 1x, a entrada cai a R$ 36.000 e o preço líquido do Flex fica em R$ 396.000, com principal remanescente de R$ 360.000. No Construtor, com obras também em 1x, a entrada é R$ 36.000, as obras R$ 72.000, o preço líquido R$ 388.000 e o saldo a financiar R$ 280.000. Em 6x não há desconto na entrada.

O servidor recalcula os descontos e registra a versão específica da entrada, sua base, percentual, prazo, desconto e valor líquido em `plan_terms.pricing`. Simulador geral, corretor, PDFs e documentos usam esses valores. Propostas submetidas anteriormente mantêm seus cronogramas e condições. Os controles de aprovação continuam considerando o desconto total e o preço mínimo; a exigência percentual da entrada é verificada sobre sua base anterior ao desconto.

A publicação instala primeiro o cálculo compatível, publica a interface e só então ativa a escala. Validação inclui as seis opções na interface, comparação entre navegador e servidor em 307 cenários, cálculos de centavos, entrada zero, balões, Price/SACOC, combinação de descontos e persistência nos fluxos geral e do corretor.


## Condição vigente: taxa única de 0,60% ao mês

A política ativa agora utiliza **0,60% ao mês em todos os prazos de financiamento do Flex e do Investidor/Construtor**, inclusive 240 meses. A taxa também se aplica à capitalização dos balões Flex e à SACOC. No Construtor, refere-se ao saldo após a etapa de obras; entrada e obras conservam suas condições. Permanecem o IPCA, os descontos, os limites e os cronogramas de propostas já salvas.

No Flex, as opções de 96, 120, 180 e 240 parcelas usam a mesma taxa. No Construtor, as opções de 120, 180 e 240 parcelas também usam 0,60%. A taxa padrão e todas as faixas foram atualizadas na política consultada pelos simuladores geral e do corretor. A alteração foi aplicada e verificada no banco de produção, sem necessidade de modificar o código da interface.

Verificação: simulações sintéticas no servidor para todos os prazos ofertados, cálculo Price, SACOC, juros dos balões e rejeição de taxas antigas. Teste local confirmou que a migração preserva os demais parâmetros e propostas anteriores, além de registrar a alteração uma única vez na auditoria.

**Histórico:** as análises abaixo descrevem condições anteriores e não representam a taxa vigente.


## Atualização autorizada: Flex de 240 meses a 0,67% ao mês

A condição do **Flex em 240 meses passa a 0,67% ao mês**, substituindo os 0,85% da análise original abaixo. A taxa também é utilizada na SACOC e nos balões do Flex. O Construtor mantém sua tabela própria, com 240 meses a 0,85%. A faixa vigente alcança os prazos de 181 a 240 meses; propostas e contratos já salvos preservam seus cronogramas.

Para R$ 100.000 de principal, Price, sem balões e com o primeiro pagamento em um mês:

| Condição | Prestação antes do IPCA futuro |
| --- | ---: |
| Flex — 180 meses a 0,60% a.m. | R$ 910,05 |
| Flex — 240 meses a 0,67% a.m. | R$ 838,93 |
| Construtor — 240 meses a 0,85% a.m. | R$ 978,31 |

O novo Flex de 240 meses reduz a prestação em aproximadamente **7,81%** frente ao Flex de 180 meses. Sua taxa efetiva anual é de aproximadamente 8,343%, antes da correção contratual pelo IPCA. Uma quota de principal de R$ 10.000 nos balões passa a R$ 10.834,30 no mês 12, R$ 11.738,20 no mês 24, R$ 13.778,54 no mês 48 e R$ 18.984,82 no mês 96. Na SACOC de 240 meses, por R$ 100.000 de principal, a primeira mensal é R$ 419,46 e a última, R$ 2.069,21, antes do IPCA.

**Histórico da avaliação:** as seções seguintes registram a análise anterior, quando o Flex de 240 meses estava em 0,85%. Os cenários de valor presente a 0,85% continuam sendo hipóteses de comparação, e não uma taxa de capital verificada da Évora. Para comparar fluxos sem inflação futura, a taxa de desconto deve ser real; isso pressupõe correção contratual que recomponha o índice. A escala Safra, por exemplo, produz valores presentes próximos entre seus quatro prazos quando a referência real é 0,60% ao mês, portanto a entrada de 17,90% indicada no cenário a 0,85% não é uma exigência universal.

## Condições implementadas

Esta revisão acompanha a versão 2 dos cálculos comerciais da política Solaris. O preço de tabela do estoque permanece inalterado. O simulador distingue o valor base da negociação, o desconto automático do plano e o valor líquido da venda. Eventual negociação do valor base continua sujeita à aprovação pelo desconto total em relação ao preço de tabela.

| Plano | Desconto | Fluxo de pagamento |
| --- | --- | --- |
| Pagamento à vista | 18% sobre o valor base | Uma parcela pelo valor líquido, sem juros e sem indexador no cronograma |
| Safra | 10%, 6,666…%, 3,333…% ou 0%, conforme 1, 2, 3 ou 4 balões | Entrada à vista e saldo positivo em 1 a 4 pagamentos anuais, sem juros e sem mensalidades |
| Flex | Sem novo desconto automático | Prazos anteriores preservados, acrescidos de 240 meses a 0,85% ao mês; balões com a taxa de juros das mensais |
| Investidor/Construtor | Até 10% somente na etapa de obras | Entrada de 10% do valor base; obras de 20% do valor base, menos seu desconto; saldo de 70% do valor base; opção de 240 meses a 0,85% ao mês |

O IPCA anteriormente contratado foi preservado nos planos a prazo. Juros e atualização monetária são componentes diferentes; o cronograma projetado não inclui o IPCA futuro. A SACOC continua exclusiva do Flex, e a Tabela Price permanece a opção inicial.

## Regras para evitar interpretações divergentes

- **Safra:** desconto = `valor_base × 0,10 × (4 − quantidade_balões) / 3`. Aplica-se o desconto uma única vez e depois calcula-se a entrada sobre o valor líquido. O saldo é dividido entre os balões anuais. Liquidação integral em uma parcela utiliza o plano Pagamento à vista.
- **Construtor:** desconto nas obras = `obras_base × 0,10 × (24 − parcelas_obras) / 23`. A redução termina em 24 parcelas, limite da política vigente. Entrada e principal do saldo financiado continuam calculados sobre o valor base, sem receber esse desconto.
- **Centavos:** os descontos proporcionais usam a fração completa; o percentual arredondado exibido ao usuário não é reutilizado no cálculo. O desconto monetário é arredondado uma vez, e diferenças de centavos nas parcelas são distribuídas sem alterar o principal.
- **Balões Flex:** o percentual configura o principal destinado aos balões. Esse principal é retirado do saldo das mensais. Cada quota é capitalizada separadamente: `quota_principal × (1 + taxa_mensal) ^ mês_do_balão`. Para balões anuais, os expoentes são 12, 24, 36 etc. A primeira mensal corresponde ao mês 1 do financiamento. Eventual carência apenas desloca vencimentos, conforme o comportamento das mensais já existente.
- **Persistência:** o servidor recalcula os valores com a política vigente, valida o líquido e registra `plan_terms.pricing` com a versão do cálculo. O cronograma registra principal e juros de cada balão Flex. Propostas e contratos anteriores não são recalculados pela nova política.
- **Aprovação:** os limites gerais de desconto e os controles de aprovação existentes não foram ampliados. O servidor compara o valor líquido com o preço de tabela efetivo do estoque, inclusive quando o valor base negociado for diferente da tabela.

### Exemplo das obras — lote com valor base de R$ 400.000

| Parcelas de obras | Desconto na etapa | Desconto monetário | Obras a pagar |
| ---: | ---: | ---: | ---: |
| 1 | 10% | R$ 8.000,00 | R$ 72.000,00 |
| 6 | 7,826…% | R$ 6.260,87 | R$ 73.739,13 |
| 12 | 5,217…% | R$ 4.173,91 | R$ 75.826,09 |
| 18 | 2,608…% | R$ 2.086,96 | R$ 77.913,04 |
| 24 | 0% | R$ 0,00 | R$ 80.000,00 |

Em uma parcela de obras, o valor líquido da venda é R$ 392.000,00: R$ 40.000,00 de entrada, R$ 72.000,00 de obras e R$ 280.000,00 de principal do saldo. O desconto de 10% nas obras equivale a 2% do valor base total, porque as obras representam 20% dele. Os juros do saldo financiado são adicionados posteriormente.

## Avaliação econômica

As comparações seguintes são cenários matemáticos, não uma apuração da margem do empreendimento. Usam valores antes da correção monetária futura, não incorporam inadimplência, tributos, comissões ou custos de infraestrutura e não substituem o custo de capital efetivo da empresa. A taxa de 0,85% ao mês é uma referência de comparação retirada da condição solicitada, não uma taxa de captação verificada.

### 1. Flex: 240 meses aumentam a prestação em relação à opção atual de 180 meses

Para o mesmo principal de R$ 100.000, usando Tabela Price, primeira mensal em um mês e sem balões:

| Condição | Prestação mensal | Total das mensais arredondadas |
| --- | ---: | ---: |
| Flex — 180 meses a 0,60% a.m. | R$ 910,05 | R$ 163.809,00 |
| Flex — 240 meses a 0,85% a.m. | R$ 978,31 | R$ 234.794,40 |
| Construtor — 180 meses a 0,75% a.m. | R$ 1.014,27 | R$ 182.568,60 |
| Construtor — 240 meses a 0,85% a.m. | R$ 978,31 | R$ 234.794,40 |

No Flex, a prestação de 240 meses é aproximadamente 7,50% maior que a de 180 meses. A taxa de 240 meses que igualaria a prestação de 180 meses a 0,60% seria aproximadamente 0,76334% ao mês; para reduzi-la, seria necessário ficar abaixo desse patamar. A condição solicitada de 0,85% foi preservada, mas a opção não deve ser apresentada como uma redução de prestação.

No Construtor, 240 meses reduzem a prestação do saldo em aproximadamente 3,55% em relação a 180 meses, aumentando o prazo e o desembolso total. A comparação vale para o saldo financiado, depois da etapa de entrada e obras.

### 2. Safra: desconto linear não produz equivalência de valor presente

Cenário: valor base de R$ 400.000, entrada zero, primeiro balão em 12 meses, demais balões anuais e taxa de desconto de referência de 0,85% ao mês. A quitação à vista com desconto gera R$ 328.000 no momento inicial.

| Balões Safra | Desconto | Valor líquido sem juros | Valor presente na referência adotada |
| ---: | ---: | ---: | ---: |
| 1 | 10% | R$ 360.000,00 | R$ 325.230,80 |
| 2 | 6,666…% | R$ 373.333,33 | R$ 320.989,12 |
| 3 | 3,333…% | R$ 386.666,67 | R$ 316.670,22 |
| 4 | 0% | R$ 400.000,00 | R$ 312.305,06 |

Na referência utilizada, todas essas opções têm valor presente inferior ao pagamento à vista, apesar de seus valores nominais maiores. Com quatro balões e sem entrada, a diferença é R$ 15.694,94. Isso é consequência do crédito sem juros e da postergação do recebimento, não um erro da fórmula de desconto.

Mantidas as demais premissas, as entradas percentuais sobre o valor líquido que aproximariam o valor presente do Safra ao à vista seriam 7,96%, 13,39%, 16,19% e 17,90%, respectivamente. Esses percentuais são referências de análise: o mínimo de entrada vigente não foi alterado por esta revisão.

A escolha econômica depende do custo de capital efetivo, da correção contratual, das datas e do objetivo comercial. O Safra pode ser pertinente para adequar o vencimento à renda anual do comprador, mas não deve ser tratado como economicamente equivalente ao à vista apenas porque seu desconto diminui com o prazo.

### 3. Balões corrigidos por juros eliminam o crédito sem juros dessa parcela do Flex

Com 0,85% ao mês, uma quota de principal de R$ 10.000 resulta em aproximadamente R$ 11.069,06 no mês 12, R$ 12.252,41 no mês 24, R$ 13.562,27 no mês 36 e R$ 15.012,16 no mês 48, antes do IPCA. No mês 96, alcança R$ 22.536,51. O limite de oito balões da política Flex foi preservado.

No momento inicial do financiamento, o valor presente desses balões, descontado pela mesma taxa aplicada a eles, corresponde ao principal reservado, salvo diferenças de centavos. O principal não é cobrado novamente nas mensais. A plataforma apresenta os valores de cada vencimento e a separação entre principal e juros.

### 4. Obras: o desconto incentiva recebimento antecipado, mas exige olhar o fluxo completo

O desconto máximo das obras reduz a venda em 2% do valor base na configuração atual. A redução da quantidade de parcelas de obras também pode antecipar o início do saldo financiado, pois o saldo começa depois do término da entrada e das obras. Portanto, a decisão deve considerar o conjunto do fluxo, incluindo meses em que entrada e obras vencem simultaneamente.

O desconto não equivale à autorização para conceder 10% sobre todo o lote. A plataforma mantém essa distinção na simulação, nos documentos e no servidor.

### 5. SACOC e datas exigem atenção comercial

Na SACOC vigente da plataforma, para R$ 100.000 distribuídos em 240 meses a 0,85%, a primeira mensal é R$ 420,21 e a última R$ 3.176,91, antes do IPCA. O último pagamento é aproximadamente 7,56 vezes o primeiro. A prestação inicial isolada não representa a capacidade de pagamento necessária durante todo o contrato; o resumo já mostra a primeira e a última mensal.

As datas continuam negociáveis dentro das regras existentes e sujeitas à aprovação. Postergar o primeiro balão Safra, a primeira mensal ou o pagamento único sem remunerar a espera reduz o valor presente. Recomenda-se estabelecer administrativamente uma janela máxima de vencimento para o à vista e para o primeiro balão Safra, ou exigir análise explícita dessas postergações. Nenhum limite comercial novo de datas foi presumido nesta implementação.

### Parecer

A estrutura de cálculo é coerente quando os descontos são aplicados às bases corretas e os juros dos balões são separados do principal. A adequação econômica é condicional: o Flex de 240 meses não reduz a prestação perante o Flex atual de 180 meses; o Safra sem entrada concede financiamento economicamente relevante; e a SACOC longa concentra pagamentos maiores no futuro. A margem do desconto à vista precisa ser confrontada com os custos efetivos do lote, despesas comerciais e necessidade de caixa.

## Referências de metodologia

- Banco Central, [metodologia de financiamento com prestações fixas](https://www3.bcb.gov.br/CALCIDADAO/publico/exibirMetodologiaFinanciamentoPrestacoesFixas.do?method=exibirMetodologiaFinanciamentoPrestacoesFixas): capitalização mensal e fórmula da Tabela Price.
- Banco Central, [metodologia do valor futuro de um capital](https://www3.bcb.gov.br/CALCIDADAO/publico/exibirMetodologiaValorFuturoCapital.do?method=exibirMetodologiaValorFuturoCapital): capitalização composta.
- IBGE, [inflação e calculadora do IPCA](https://www.ibge.gov.br/explica/inflacao.php): atualização monetária pelo fator acumulado do índice.

Os valores comparativos deste documento foram calculados para os cenários descritos; não são valores publicados pelas fontes de metodologia.
