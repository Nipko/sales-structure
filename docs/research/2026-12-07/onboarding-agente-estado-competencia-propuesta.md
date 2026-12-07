# Onboarding del agente: estado actual, competencia y propuesta de dos modos

- Fecha: 2026-12-07 · Estado: **investigación y propuesta, no aprobada**. No cambia código del producto.
- Objetivo del dueño: que cualquier persona, con el mínimo de tiempo y de conocimiento, configure el agente de su negocio y el resultado sea útil, exacto y confiable. Dos modos que conviven: un **chat guiado** (la persona cuenta su negocio y sube lo que tenga) y un **modo detallado** (cosa por cosa).
- Método: lectura de la base de conocimiento y los ADR, revisión del código en `main` (commit `3642a1966`) y consulta de documentación oficial de 17 productos el 2026-12-07. No se probó ningún producto con cuenta propia ni se desplegó nada.

## Resumen

1. **Lo difícil ya está construido, y casi nadie más lo tiene.** Parallly guarda los datos del negocio como valores tipados, con versión y procedencia (`requirement_values`), sabe qué necesita cada tipo de negocio (95 requisitos, 29 perfiles, 271 intenciones), verifica con cita literal lo que un modelo extrae, genera un ensayo con las preguntas de ese negocio y lo califica contra la verdad, y le dice al agente en cada turno qué sabe y qué no. En la documentación oficial de los 17 productos revisados no aparece ninguno que haga las cuatro cosas.
2. **Lo que falta es la puerta de entrada.** No existe un chat de onboarding. El copiloto es un botón sobre documentos ya subidos en otra pantalla. La plataforma no lee Excel, ni fotos, ni PDF escaneados, ni más de una página web por vez, y el catálogo (productos, servicios, precios) no se puede proponer desde un documento. Para dejar un agente listo, una persona recorre hoy entre 8 y 10 pantallas.
3. **Recomendación: una sola verdad y dos puertas.** No construir un segundo sistema. El chat guiado debe ser una forma nueva de alimentar la tubería que ya existe (fuente → extracción → propuesta con evidencia → chequeo determinista → una persona aprueba → `BusinessFactsService` → preparación → ensayo → salida). El modo detallado es el panel de preparación que ya existe, reordenado. Los dos escriben en el mismo lugar y se puede pasar de uno a otro en cualquier momento.
4. **Primero el catálogo desde Excel y la medición del copiloto; después el chat; después fotos y voz.** El precio y «¿tienen X?» son las preguntas más frecuentes y hoy son el hueco más grande. Detalle en la [parte 4](#4-plan-por-fases).

---

## 1. Estado actual

### 1.1 El recorrido de hoy

| Paso | Qué pide | Dónde |
|---|---|---|
| Registro | 4 campos, o Google / Microsoft | `apps/dashboard/src/app/signup/page.tsx` |
| Alta (4 pasos) | Empresa (5 campos obligatorios de unos 14), público, objetivos, plan | `apps/dashboard/src/app/onboarding/page.tsx`; `POST /auth/complete-onboarding` |
| Asistente (3 pasos) | Nombre y saludo del agente, chat de prueba, conectar canal, «listo» | `apps/dashboard/src/app/admin/setup-wizard/page.tsx` |
| Después | Horario, información del negocio, políticas, FAQs, conocimiento, catálogo, preparación, editor del agente | pantallas separadas, varias sin entrada en la barra lateral |

El alta crea el tenant, su esquema, un agente por defecto según industria, subtipo y objetivos, y el enlace de prueba (`apps/api/src/modules/auth/auth.service.ts`). **El sitio web que la persona declara en el alta se guarda pero no se lee**: el único que llama al rastreador es la pantalla de Conocimiento (`knowledge.controller.ts:222`).

En el asistente, las cuatro tarjetas de la receta («qué ofreces», «dónde y cuándo», «cómo te compran», «las preguntas») son de solo lectura y enlazan a otras pantallas (`setup-wizard/_components/RecipeSetupCards.tsx`). El paso final ofrece conocimiento, aprendizaje y simulación, y su código dice por qué no ofrece más: foto, nota de voz e historial «no se presentan como importables hasta que haya extracción, consentimiento y revisión humana detrás» (`OptionalSetupPaths.tsx`).

### 1.2 Lo que existe y funciona

| Pieza | Qué hace | Fuente |
|---|---|---|
| Especificación del negocio | 95 requisitos, 15 objetos, 29 perfiles, 271 intenciones. Cada requisito declara estructura, validación, nivel (bloqueante / necesario / recomendado), qué hace el agente si falta y cuál es la respuesta verdadera | `packages/business-spec/spec/*.yaml`, `docs/domain/business-requirements.md` |
| Valores con procedencia | Una sola puerta de escritura, con validación, versión, actor y origen | `modules/readiness/business-facts.service.ts`; ADR 0007 |
| Panel de preparación | Veredicto (`no_listo`, `limitado`, `listo`), huecos por nivel, un formulario por requisito generado desde la especificación, valores por defecto aceptables en un paso | `/admin/readiness`; ADR 0004, 0008 |
| Lo que lee el agente | Horario, políticas, «no ofrecemos» e identidad salen del mismo valor que ve el panel | `business-facts.reader.ts`; ADR 0009 |
| Contrato del turno | `<knowledge_status>` le dice al agente qué puede afirmar y qué no consta; además se verifica la respuesta con evidencia antes de enviarla | `readiness-context.service.ts`; ADR 0010, 0016 |
| Copiloto de onboarding | Lee documentos, páginas del dominio propio y FAQs ya cargados; propone valores con cita literal; el código descarta toda propuesta cuya cita o cifra no esté en la fuente; una persona aprueba | `modules/onboarding-copilot/`, `packages/business-spec/src/copilot.ts`; ADR 0012, 0031 |
| Ensayo | Hasta 40 preguntas generadas desde los datos del tenant, respuesta esperada de `qaTruth`, calificación determinista primero y juez después; distingue «falta un dato» de «la plataforma respondió mal» | `modules/rehearsal/`; ADR 0013 a 0015 |
| Control de salida | Publicar exige no estar en `no_listo` y, en `limitado`, reconocer cada tema que quedará sin respuesta | `go-live.service.ts`; ADR 0010 |
| Preguntas pendientes | Lo que el agente no supo se agrupa por tema; «lo averiguo» registra la espera del cliente; el dueño responde o lo guarda como dato; el cliente recibe el aviso | `modules/pending-knowledge/`; ADR 0011 |
| Recetas por rubro | Seis industrias escritas en cuatro idiomas con lint (38 de 104 ámbitos); «Otro» genera su receta con validador | `packages/shared/src/business-recipe.ts`, `modules/verticals/recipe-lint.ts` |
| Chat de prueba y enlace público | Probar antes de conectar un canal; enlace `/w/{id}` compartible | asistente paso 0, `DemoLinkCard` |
| Parallly Assist | Chat lateral que propone cambios de configuración y contenido; solo texto | `components/HelpAssistant.tsx`, `modules/copilot/` |

Copiloto, ensayo y preguntas pendientes no tienen bandera: están siempre activos, limitados por topes (10 análisis y 6 ensayos por tenant al día).

### 1.3 Lo que está a medias

| Pieza | Qué falta | Fuente |
|---|---|---|
| Copiloto: entradas | Solo ve lo que Conocimiento ya convirtió en texto. No recibe texto del chat, archivos, fotos ni audio. No se dispara solo: es un botón | `onboarding-extraction.service.ts` (`readSources`) |
| Copiloto: catálogo | No propone productos, servicios ni precios por ítem; no hay aprobación en lote | ADR 0012, «No entró en R6» |
| Copiloto: precisión | Única medición: 7 de 9 datos correctos (78 %) y 5 de 17 bloqueantes propuestos, en un tenant dental, antes de las correcciones #431 y #435. **No se volvió a medir.** La meta de 90 % en 15 webs reales sigue sin medirse | ADR 0031, ADR 0012 §Consecuencias |
| Conocimiento: formatos | PDF con texto, Word, texto y CSV leído como texto plano. **Sin Excel, sin OCR, sin imágenes**; un PDF escaneado falla | `knowledge.service.ts:1542-1584`; dependencias `pdf-parse`, `mammoth` |
| Conocimiento: web | Una página por pedido, y bloqueada si el plan no incluye rastreo | `knowledge.service.ts:185-254` |
| Importación de catálogo | El Excel se lee en el navegador y solo existe para cursos, inmuebles, membresías, menú y vehículos. **No hay importación para productos de inventario ni para servicios** | `components/BulkImportModal.tsx` y sus cinco pantallas |
| Fotos de producto | Un producto guarda una sola URL de imagen; el agente ya puede enviarla (`send_product_image`). No hay carga masiva ni emparejamiento foto → producto | `inventory.service.ts`, `conversations/tools/catalog-tools.ts` |
| Preguntas pendientes | «Responder solo esta vez» no se vuelve conocimiento. Fuera de la ventana de 24 h el cliente no recibe el aviso porque la plantilla de Meta no está aprobada. Al dueño nadie le avisa: tiene que abrir la bandeja | ADR 0011 §6 y §9 |
| Control de salida | Funciona en modo sombra: registra la decisión y no bloquea | bandera `readiness.goLiveGate`; ADR 0018 §4 |
| Ensayo | Es consultivo: no condiciona la salida y hay que ir a buscarlo | ADR 0013 |
| Dos sistemas en paralelo | El asistente y las pantallas viejas escriben en `tenants.settings`, `policies` y `companies`; el panel escribe en `requirement_values`. Conviven por proyección | `docs/domain/business-readiness-runtime.md`, «Escritores viejos que siguen vivos» |
| Navegación | Copiloto, pendientes, ensayo, valores por defecto, FAQs, horario, políticas y banco de imágenes no tienen entrada en la barra lateral; Preparación está bajo «Insights» | `components/layout/AppSidebar.tsx` |

### 1.4 Lo que no existe

- Un chat de onboarding. La página del copiloto es una lista de propuestas, no una conversación.
- Subir archivos durante el alta o el asistente.
- Leer una foto de un menú o de una lista de precios, o una nota de voz, para configurar. La visión y la transcripción existen, pero solo para los mensajes que envían los clientes (`modules/media-processing/`).
- Usar el historial de conversaciones del negocio para proponer datos (idea D21 de septiembre, pendiente).
- Actualizar el catálogo volviendo a subir el Excel y revisando solo las diferencias.
- Medición con dueños reales. No hay producción desde el retiro del VPS, y las cifras de calidad salen de siete tenants de prueba.

### 1.5 Qué tan confiable queda el agente

- Última medición del ensayo (E2aj, 2026-11-10, seis tenants de prueba): **94 % de aciertos (669 de 710) y 91 % de pass^3**, es decir, la misma pregunta respondida bien tres veces seguidas. El dental no pudo medirse en esa corrida por cuota agotada del proveedor (ADR 0025, adenda 7).
- La línea base de octubre era 75 % y 68 % (ADR 0016). La mejora vino de que el agente vea qué sabe y qué no, y de verificar la respuesta antes de enviarla.
- Las caídas siempre tuvieron la misma forma: un dato sembrado o un valor por defecto de la base presentado como hecho, o un dato confirmado que no llegaba al agente (ADR 0024, 0025). **La confiabilidad del agente depende de la calidad y la procedencia de los datos, que es exactamente lo que el onboarding produce.**
- Límites de esa cifra: son tenants de prueba con datos cuidados; el juez del ensayo coincide con la revisión humana cerca del 91,5 % (ADR 0015); un tenant real con un Excel desordenado no se ha medido nunca.
- Tiempo medido: un tenant dental pasó de «no listo» a «listo con límites» en unos 12 a 13 minutos de trabajo del dueño, subiendo un documento y aprobando propuestas (ADR 0031). Lo hizo una persona que conoce el panel; no es una medición con un dueño real.

---

## 2. Competencia (documentación oficial, consultada el 2026-12-07)

Avisos de lectura: las páginas se leyeron con una herramienta que las resume, así que **las cifras exactas conviene verificarlas antes de citarlas hacia afuera**. «No verificado» significa que no se encontró fuente oficial. **[S]** marca una afirmación vista solo en el resumen de un resultado de búsqueda. La mayoría de las páginas de ayuda no muestran fecha; donde la hay, se indica.

### 2.1 Empresa y comercio electrónico

| Producto | Cómo entra el negocio | Tiempo | Prueba antes de salir | Control de invenciones | Mejora continua |
|---|---|---|---|---|---|
| **Intercom Fin** | Centro de ayuda, PDF, páginas web, sincronización con Zendesk, fragmentos de pregunta y respuesta, conectores de datos en vivo ([fuente](https://fin.ai/help/en/articles/11454443-fin-features-explained)) | Solo se encontró «menos de una hora» para integrar el helpdesk; tiempo total no verificado | Vista previa, pruebas en lote de hasta 50 preguntas generadas de conversaciones pasadas, simulaciones y Evals como batería de regresión ([fuente](https://fin.ai/help/en/articles/14077180-simulations-vs-batch-tests-vs-previews)) | Solo las fuentes habilitadas; reglas de conducta; procedimientos con controles deterministas; inspección de qué fuente formó cada respuesta | Sugerencias agrupadas por tipo de hueco (falta, confuso, duplicado, contradictorio) con impacto; una persona revisa y aprueba **[S]** ([fuente](https://www.intercom.com/help/en/articles/11394959-use-ai-powered-suggestions-to-improve-fin)) |
| **Zendesk AI agents** | Centro de ayuda propio, rastreador web, conectores con sincronización diaria ([fuente](https://support.zendesk.com/hc/en-us/articles/8357749301658-Connecting-knowledge-sources-to-power-generative-replies-in-AI-agents)) | «Minutos» en el nivel básico **[S]** | Sandbox, widget de prueba y simulador de conversaciones ([fuente](https://support.zendesk.com/hc/en-us/articles/8357751802138-Best-practices-for-testing-AI-agents)) | Respuestas desde el conocimiento conectado; instrucciones; por caso de uso se elige procedimiento generativo o diálogo guionado | Knowledge Builder genera artículos desde el historial y los deja como borrador «generado por IA» (2025-11-20) **[S]** |
| **Sierra** | Artículos, políticas e integraciones; un asistente redacta los flujos a partir de procedimientos escritos ([fuente](https://sierra.ai/product/agent-studio)) | No verificado | Simulaciones con clientes ficticios y un agente juez; casos generados desde procedimientos y transcripciones; las versiones se bloquean si la simulación falla ([fuente](https://sierra.ai/blog/simulations-the-secret-behind-every-great-agent), 2025-08-19) | Agentes supervisores que auditan cada respuesta y acción ([fuente](https://sierra.ai/blog/enterprise-grade-agents), 2025-10-02) | Detección de temas ausentes; aprobación humana explícita no verificada |
| **Decagon** | Artículos, políticas, conversaciones pasadas; los procedimientos del cliente se convierten en lógica estructurada | **Unas 6 semanas**, con equipo del proveedor ([fuente](https://decagon.ai/blog/ai-customer-support-setup), 2026-01-10) | Simulaciones; se suben transcripciones difíciles y se generan los casos; salida gradual por porcentaje de tráfico o por canal ([fuente](https://decagon.ai/blog/decagon-simulations), 2025-09-23) | Procedimientos para pasos deterministas; trazas con los artículos usados | Monitoreo continuo y sugerencias de conocimiento; aprobación humana no verificada |
| **Gorgias AI Agent** | Guías, centro de ayuda, sitio de la tienda, URL, documentos; **el catálogo de Shopify va aparte, estructurado** ([fuente](https://docs.gorgias.com/en-US/knowledge-explained-6556817)) | No verificado; requiere tienda Shopify | Zona de pruebas gratuita que muestra el razonamiento y el conocimiento usado; salida por canal ([fuente](https://docs.gorgias.com/en-US/test-how-ai-agent-responds-to-customer-questions-828087)) | Temas que siempre pasan a una persona **[S]**; borrador y publicación | «Oportunidades» (beta): llenar un hueco y resolver un conflicto entre fuentes, mostradas lado a lado ([fuente](https://docs.gorgias.com/en-US/continuously-improve-ai-agent-with-opportunities-beta-4858461)) |
| **Shopify (agente de Inbox)** | No se sube nada: lee catálogo, políticas y páginas de la tienda, más «hechos de la tienda» generados que el comerciante corrige ([fuente](https://help.shopify.com/en/manual/inbox/ai), [base de conocimiento](https://help.shopify.com/en/manual/promoting-marketing/knowledge-base)) | Un interruptor | No verificado | Responde solo con datos de la tienda; pasa a una persona | Métricas de qué preguntan los clientes y si la IA puede responder. Sidekick es para el comerciante, no habla con clientes **[S]** |
| **Ada** | Integraciones de conocimiento, URL, artículos propios; asistente inicial con plantilla por industria ([fuente](https://docs.ada.cx/docs/welcome/key-concepts)) | Sin cifra; la documentación dice que el equipo de Ada preconfigura la mayoría | Simulaciones de varios turnos con resultados esperados y herramientas simuladas ([fuente](https://docs.ada.cx/docs/optimization/testing/simulations)) | Instrucciones, guías situacionales, procesos de orden fijo; revisión final contra fuentes aprobadas **[S]** | Temas ordenados por potencial de automatización |

### 2.2 Pymes y WhatsApp en Latinoamérica

| Producto | Cómo entra el negocio | Tiempo | Prueba | Control de invenciones | Mejora continua |
|---|---|---|---|---|---|
| **Tidio Lyro** | URL (hasta 500), preguntas y respuestas a mano o por CSV de dos columnas, PDF, productos de Shopify o WooCommerce. Las imágenes dentro del PDF no se importan ([fuente](https://help.tidio.com/hc/en-us/articles/14543666652316), 2026-11-24) | **«10 minutos»**, en cuatro pasos ([fuente](https://help.tidio.com/hc/en-us/articles/15607494952604-Lyro-a-quick-setup), 2026-11-24) | Chat de prueba que no consume cuota | «Revisar fuentes» muestra de dónde salió cada respuesta | Lista de preguntas sin respuesta por frecuencia, con respuesta sugerida desde chats humanos; las extraídas de chats quedan apagadas hasta que una persona las revisa |
| **ManyChat** | Solo enlace (una página) o texto ([fuente](https://community.manychat.com/product-updates/knowledge-v2-import-website-content-and-review-what-your-ai-knows-9132), 2026-02-24) | No verificado | Chat de prueba que señala la información faltante y deja agregarla y volver a probar ([fuente](https://community.manychat.com/product-updates/ai-playground-test-your-ai-detect-knowledge-gaps-and-go-live-with-confidence-9189), 2026-03-03) | El texto extraído se revisa y edita antes de activarse | En la prueba; lista en vivo no verificada |
| **Respond.io** | PDF, Word, CSV, PowerPoint, **imágenes** y URL con profundidad de rastreo; 20 MB por espacio ([fuente](https://respond.io/help/ai-agents/managing-ai-knowledge-sources), 2026-11-19) | «Minutos» ([fuente](https://respond.io/faq/what-can-respondio-ai-agents-handle-and-how-are-they-trained), 2026-12-02) | Chat de prueba con etiqueta de fuentes | Busca primero en las fuentes y pasa a una persona si no encuentra | No verificado. El propio proveedor advierte que un catálogo viejo puede ganarle a una lista de precios nueva **[S]** |
| **Chatbase** | Archivos, texto, sitio web, preguntas y respuestas, Notion; Excel solo para subir preguntas y respuestas; sin imágenes; el PDF escaneado falla ([fuente](https://www.chatbase.co/docs/user-guides/chatbot/data-sources)) | No verificado | Zona de pruebas con «mostrar fuentes» y comparación de modelos ([fuente](https://www.chatbase.co/docs/user-guides/quick-start/response-quality)) | Por instrucción («responde solo con tus datos») | «Corregir» guarda la respuesta como pregunta y respuesta |
| **Voiceflow** | Web, documentos, **tablas CSV y Excel (cada fila es un fragmento)** y Shopify con inventario ([fuente](https://www.voiceflow.com/docs/documentation/build/importing-data-sources)) | Es una herramienta de construcción, no un asistente para pymes | **Baterías de pruebas guionadas y simulaciones**, por lotes ([fuente](https://www.voiceflow.com/docs/platform/rehearsal/tests-vs-simulations)) | Cadena de respaldo cuando no hay coincidencia | Evaluación de transcripciones con un modelo |
| **Kommo** | URL (hasta 1.500 páginas), Word y PDF; solo texto ([fuente](https://support.kommo.com/docs/add-and-manage-ai-knowledge-sources), 2026-11-30) | Configuración automática desde los datos del alta | Modo de prueba sin efectos, con fuentes y aviso de «hueco de conocimiento» ([fuente](https://support.kommo.com/docs/ai-agent-testing), 2026-11-30) | Si no hay información relevante, no responde | Huecos en el detalle de la actividad |
| **Leadsales (México)** | Texto libre, temas, PDF, Word, **Excel** e **imágenes**; un archivo puede marcarse para que el agente lo envíe ([fuente](https://leadsales.io/docs/configurar-lead-agent/), 2026-11-12) | No verificado; beta | Pestaña de prueba; las pruebas no leen los adjuntos | Borrador y publicación con diferencias y vuelta atrás | No verificado |
| **Botmaker** | PDF, Word, **Excel**, texto y URL ([fuente](https://help.botmaker.com/en/help/304989417031566713), 2026-07-30) | Sin cifra | Prueba con el razonamiento visible | Instrucciones de cuándo consultar cada base | No verificado |
| **Wati** | Sitio web, documentos y pares de preguntas ([fuente](https://astra-help.wati.io/en/articles/11755911-how-to-train-your-ai-agent), 2026-06-02) | No verificado | No verificado | No verificado | No verificado |
| **Agente de IA de la app WhatsApp Business (Meta)** | Pasos guiados dentro de la app; **documentos, imágenes y fotos** de productos, precios y políticas; catálogo, perfil, sitio web y chats anteriores ([fuente](https://faq.whatsapp.com/1868464300583929), [producto](https://whatsappbusiness.com/products/business-app-ai-agent/)) | «Minutos»; disponible en países y negocios seleccionados | Chatear como cliente; paso de «probar y activar» | Temas a evitar o transferir; avisa que los mensajes «pueden no ser exactos» | **El agente le escribe al dueño para pedir el dato que falta** y aprende de sus respuestas manuales, revisables |

Zenvia, Darwin AI, Vambe, Callbell, Cliengo, Yalo, B2Chat, Truora y Treble quedaron fuera: no se encontró detalle oficial verificable de su onboarding.

### 2.3 Lo que hacen los mejores

1. **El agente responde solo con fuentes habilitadas, y cada respuesta se puede rastrear** hasta la fuente y la regla que la formaron.
2. **Tres capas separadas:** conocimiento en texto, reglas de conducta y procedimientos deterministas para las acciones.
3. **Simulaciones como batería de regresión**, sembradas con conversaciones reales, que se repiten con cada cambio y pueden bloquear una versión (Sierra, Fin, Ada, Decagon).
4. **Salida gradual:** por canal, por público o por porcentaje.
5. **Bucle de huecos desde conversaciones reales**, agrupados, con impacto y evidencia.
6. **La IA propone y una persona aprueba.** No se encontró ningún proveedor que documente publicación automática.
7. **Los datos estructurados van aparte del texto** cuando la plataforma es su dueña (Shopify, Gorgias).
8. **El mercado se parte en dos:** autoservicio en minutos con un agente que solo responde desde texto, o semanas con personal del proveedor.

### 2.4 Lo que casi nadie hace

- **Verdad estructurada.** Horarios, precios y políticas viven como texto libre en casi todos. No se encontró documentación de datos del negocio tipados y versionados.
- **Verificar lo extraído.** Solo ManyChat y Tidio ponen una revisión humana entre extraer y usar. Nadie documenta que compruebe un precio extraído contra su fuente.
- **Excel de inventario.** Voiceflow, Botmaker, Leadsales y Respond.io lo aceptan, pero como texto para búsqueda, no como inventario consultable con vigencia.
- **Fotos.** Meta, Respond.io y Leadsales aceptan imágenes; ninguno documenta qué extrae de ellas.
- **Pruebas generadas desde los datos del propio negocio.** Las herramientas para pymes ofrecen un chat manual.
- **Onboarding conversacional.** Solo los pasos guiados de Meta y su agente que le pregunta al dueño se acercan. Nadie documenta decirle al dueño qué sabe y qué le falta a su agente según su tipo de negocio.

---

## 3. Brecha y propuesta

### 3.1 La brecha

| Tema | Los mejores | Parallly hoy | Brecha |
|---|---|---|---|
| Verdad del negocio | Texto libre (pymes) o conectores (empresa) | Valores tipados, versionados y con procedencia | **Ventaja** |
| Verificación de lo extraído | Revisión humana en dos productos | Cita literal y cifras comprobadas por código, más aprobación | **Ventaja** |
| Ensayo | Baterías en empresa; chat manual en pymes | Generado desde los datos del tenant y calificado contra la verdad | **Ventaja**, pero escondido y consultivo |
| Qué sabe y qué no | Fuentes por respuesta | Veredicto por tipo de negocio y contrato por turno | **Ventaja** |
| Entrada de fuentes | URL con rastreo, PDF, Word, Excel, imágenes | PDF con texto, Word, una página web; nada en el alta | **Atrás** |
| Catálogo | Sincronización con Shopify o Excel como texto | Importación en cinco pantallas; nada desde documentos; sin inventario ni servicios | **Atrás** |
| Tiempo y esfuerzo | «10 minutos», una pantalla | 8 a 10 pantallas; 12 minutos para alguien experto | **Atrás** |
| Conversación con el dueño | Meta le pregunta al dueño por WhatsApp | Bandeja que hay que abrir | **Atrás** |
| Salida gradual | Por canal, público o porcentaje | Lista blanca de contactos de prueba; control en sombra | Parcial |
| Aprendizaje de chats humanos | Tidio, Chatbase, Meta, con revisión | No | **Atrás** |

Lectura: Parallly construyó el motor de confianza que los productos de empresa tienen y los de pymes no, pero le puso delante una entrada más difícil que la de cualquier producto de pymes. La oportunidad es ofrecer la facilidad de «sube lo que tengas» con una garantía que los demás no documentan: nada entra como hecho sin evidencia y sin que una persona lo confirme.

El competidor a vigilar para el negocio pequeño es el agente de la app WhatsApp Business: está dentro de la app que el negocio ya usa, acepta fotos y documentos y le pregunta al dueño. Meta misma avisa que sus mensajes pueden no ser exactos. La diferencia defendible de Parallly es exactitud demostrable, varios canales, acciones (reservar, pedir) y ensayo.

### 3.2 Principios de la propuesta

1. **Una sola verdad, dos puertas.** El chat y el modo detallado leen y escriben los mismos valores (`requirement_values` y las tablas de catálogo con procedencia). No hay «estado del asistente» aparte: el progreso es la evaluación de preparación.
2. **La especificación conduce, el modelo redacta.** Qué preguntar y en qué orden lo decide el motor (bloqueantes primero, luego por demanda de las intenciones). El modelo formula la pregunta en lenguaje natural y extrae la respuesta. Así el chat es confiable y no depende de la ocurrencia del modelo.
3. **Toda afirmación lleva evidencia que el dueño puede ver.** Una cita del documento, una fila del Excel, el recorte de la foto o su propia frase.
4. **El copiloto solo propone; una persona aprueba; se escribe por `BusinessFactsService`.** Sin excepciones, también en el chat.
5. **Las decisiones no se infieren.** Cómo se reserva, qué datos sensibles se piden, qué atiende siempre una persona: se preguntan con opciones y su consecuencia. Es la línea que ya fijó ADR 0031.
6. **El ensayo cierra el ciclo dentro del mismo recorrido**, con `qaTruth`, sin escritores y sin control de salida, como hoy.

### 3.3 Modo guiado: el flujo del chat paso a paso

El chat reemplaza al paso 0 del asistente actual. Empieza con lo que el alta ya sabe: nombre, tipo de negocio, descripción y sitio web.

| # | Momento | Qué ve la persona | Qué pasa por dentro |
|---|---|---|---|
| 1 | **Abrir** | «Voy a preparar a {Nombre} para tu {tipo de negocio}. Cuéntame o sube lo que tengas: tu página, tu lista de precios, tu menú, un Excel, fotos. Si no tienes nada, te voy preguntando.» | Si declaró sitio web, ya se está leyendo en segundo plano |
| 2 | **Subir** | Arrastra archivos, pega texto, graba una nota de voz o escribe. Cada fuente muestra «leyendo…» y luego «encontré 14 datos» | Cada fuente se guarda como documento del negocio con su origen y dispara la extracción (cola nueva) |
| 3 | **Revisar lo encontrado** | Tarjetas agrupadas: «Listos para confirmar (18)», «Se contradicen (3)», «No lo entendí (2)». Cada tarjeta muestra el dato en lenguaje llano, la evidencia y tres botones: Confirmar, Corregir, No es así | Propuestas en `agent_content_proposals`; confirmar escribe por `BusinessFactsService` con `origin=copilot` y la persona como `confirmed_by` |
| 4 | **Catálogo** | Una tabla: «Encontré 42 productos en tu Excel». Columnas reconocidas, precios resaltados, filas dudosas arriba. Confirmar todos, o corregir los marcados | Propuestas de ítems con aprobación en lote; cada fila guarda archivo, hoja y número de fila como procedencia |
| 5 | **Preguntas que faltan** | Una pregunta a la vez, con respuesta rápida: «¿Qué días y a qué hora atiendes?» con un selector de horario; «¿Cómo reservan tus clientes?» con opciones y su consecuencia | El motor elige el siguiente hueco bloqueante; el control de respuesta sale del descriptor de formulario que ya genera la especificación (`formFor`) |
| 6 | **Lo habitual** | «Para lo demás uso lo habitual en negocios como el tuyo» con la lista y Aceptar | `acceptDefaults`, que ya existe |
| 7 | **Ensayo** | «Le hice 12 preguntas de clientes típicos: respondió bien 9; en 3 no supo porque falta un dato.» Cada una abre la pregunta que falta en el mismo chat | `RehearsalService` con un banco corto; «falta un dato» vuelve al paso 5 |
| 8 | **Salir** | El veredicto en una frase, lo que quedará sin respuesta, y «Conectar mi canal» | Control de salida y el paso de canales que ya existen |
| 9 | **Después** | El mismo chat le avisa: «3 clientes preguntaron si hacen domicilio a Chía. ¿Qué les digo?» | Preguntas pendientes, por el canal del dueño |

Un medidor acompaña todo el recorrido, en lenguaje del dueño: «{Nombre} ya puede responder 14 de 20 preguntas típicas de una {tipo de negocio}». Sale de la cobertura de intenciones que el motor ya calcula.

La persona puede detenerse en cualquier momento. Lo confirmado ya vale; lo propuesto espera 30 días, como hoy.

### 3.4 Qué se sube y cómo se valida

| Fuente | Cómo se lee | Evidencia que se muestra | Validación antes de escribir |
|---|---|---|---|
| Sitio web | Rastreo de varias páginas, solo del dominio declarado | Cita literal con enlace | La de hoy: cita literal y cifras presentes en la cita (`checkCopilotProposal`) |
| PDF y Word con texto | Como hoy | Cita literal con nombre del documento | La de hoy |
| **Excel o CSV de inventario o precios** | Lectura determinista en el servidor. El modelo solo propone a qué campo corresponde cada columna, viendo encabezados y unas pocas filas. **Los precios salen de las celdas, nunca del modelo** | Archivo, hoja y fila; vista previa de la tabla | El dueño confirma el mapeo de columnas. Validación por fila: precio numérico, moneda del negocio, nombres duplicados, vacíos. Las filas dudosas se muestran primero y no se importan en lote |
| **Foto de menú, lista de precios u horario; PDF escaneado** | La visión transcribe la imagen a texto; ese texto se guarda como documento y pasa por la extracción normal | El recorte de la foto junto al dato leído | Cita literal contra la transcripción, **más confirmación visual de cada cifra**, porque la transcripción puede equivocarse. Letra manuscrita: fuera de la primera versión |
| **Fotos de producto** | Se asocian a ítems del catálogo por nombre de archivo o eligiendo en pantalla; la visión sugiere a cuál corresponde | La foto junto al ítem | La foto nunca crea ni cambia un precio, una medida o una existencia. La descripción sugerida es una propuesta de texto |
| Nota de voz | Transcripción | La frase transcrita | Igual que la respuesta escrita |
| Respuesta del dueño en el chat | Extracción al formato del requisito | Su propia frase y la tarjeta «Entendí: lunes a viernes de 8 a 6. ¿Es correcto?» | `validateRequirementValue`. Se escribe solo al confirmar la tarjeta |

Tres niveles según el riesgo:

- **Decisiones** (modo de reserva, datos sensibles, qué atiende una persona): nunca se proponen; se preguntan.
- **Hechos con cifras** (precios, horarios, cargos, plazos): evidencia literal y confirmación por dato, o por tabla en el catálogo.
- **Texto descriptivo** (qué es el negocio, cómo llegar): se puede confirmar en grupo.

Dos reglas más. Si dos fuentes dicen cosas distintas, se muestra la contradicción y el dueño elige, como ya hace el copiloto. Y al volver a subir un Excel se muestran solo las diferencias («cambian 12 precios, 3 productos nuevos, 2 desaparecen») para aprobarlas.

Qué documentos se piden depende del tipo de negocio, y sale de la especificación: a un restaurante, el menú; a una tienda, el inventario; a una clínica, servicios, precios y política de cancelación.

### 3.5 Modo detallado

Es el panel de preparación con sus formularios, más las pantallas de catálogo. Los cambios propuestos son de orden y de nombre, no de motor:

- Un lugar con nombre claro en la barra lateral («Lo que sabe {Nombre}»), con sus partes a la vista: datos del negocio, catálogo, documentos, propuestas por revisar, preguntas de clientes, ensayo y salida.
- Cada dato muestra de dónde vino: «lo dijiste en el chat», «de tu Excel del 3 de diciembre», «lo escribiste aquí», con su historial de versiones, que ya existe.
- Lo que hoy vive en pantallas viejas (horario, políticas, identidad) pasa a escribirse por `BusinessFactsService`, y se retiran las proyecciones. Es el paso pendiente que ya describe `business-readiness-runtime.md`.
- El editor del agente (tono, reglas, herramientas) sigue aparte: es conducta, no hechos del negocio.

### 3.6 Cómo se conectan los dos modos

- Cada tarjeta del chat tiene «Ver en detalle», que abre el formulario del requisito, y cada formulario tiene «Preguntarle al asistente».
- Lo que se confirma en un modo aparece confirmado en el otro al instante, porque es el mismo valor.
- El chat no repite lo ya confirmado y no pisa lo que el dueño escribió a mano: un valor escrito por otra puerta ya deja las propuestas abiertas como reemplazadas.
- Quien empieza en detallado puede subir un archivo allí mismo y recibir las mismas propuestas.
- Un mismo medidor y un mismo veredicto en los dos.

### 3.7 Qué habría que construir y qué se reutiliza

| Necesidad | Se reutiliza | Se construye |
|---|---|---|
| Propuestas y aprobación | `agent_content_proposals`, `CopilotProposalsService`, `checkCopilotProposal` | Propuestas de ítems de catálogo y aprobación en lote (lo que ADR 0012 dejó fuera) |
| Extracción | `OnboardingExtractionService` | Cola y disparo automático al subir o declarar la web; extracción desde un mensaje del chat |
| Lectura de archivos | `pdf-parse`, `mammoth`, visión y transcripción de `media-processing` | Lector de Excel en el servidor; transcripción de imágenes y PDF escaneados para onboarding; rastreo de varias páginas |
| Conducción del chat | Evaluación de preparación, `gap_message`, `formFor`, Assist | El conductor (qué preguntar ahora) y la interfaz de chat con tarjetas |
| Catálogo | Tablas con procedencia, `stampRowProvenance`, `BulkImportModal` | Importación para inventario y servicios; varias fotos por producto |
| Ensayo | `RehearsalService`, `generateRehearsal`, `gradeCase` | Un banco corto dentro del chat y el enlace de «falta un dato» a la pregunta |
| Después | `PendingQuestionsService`, `ProactiveDispatchService` | Aviso al dueño por su canal; plantilla de Meta; ofrecer guardar como dato una respuesta de una vez |

### 3.8 Riesgos

- **Un chat que parece inteligente y escribe datos sin respaldo.** Es el riesgo principal y la razón del principio 2. El modelo no decide qué preguntar ni escribe nada.
- **La foto mal leída.** Por eso la confirmación visual por cifra y el recorte al lado.
- **Aprobar en lote sin mirar.** Las filas dudosas van primero y no entran en el lote; el ensayo detecta después lo que se coló.
- **Costo.** Visión y extracción cuestan por archivo. Hace falta un tope por tenant y por plan, que hoy no existe (ADR 0012).
- **Instrucciones escondidas en un documento.** Las fuentes ya se marcan como dato y nunca como instrucción; hay que mantenerlo en los lectores nuevos.
- **Catálogo viejo.** Un Excel subido una vez envejece. Hace falta fecha de vigencia y un recordatorio.
- **No hay dónde medir.** Sin producción, todo se validaría en tenants de prueba hasta que exista el entorno de AWS o se use el entorno provisional.

---

## 4. Plan por fases

Ordenado por resultado. Tamaños: S, días; M, una a dos semanas; L, tres semanas o más.

| Fase | Qué entrega | Por qué en este orden | Tamaño |
|---|---|---|---|
| **0. Medir y destapar lo que ya hay** | Volver a medir precisión y cobertura del copiloto con un conjunto etiquetado (15 sitios reales y los documentos de los tenants de prueba). Leer el sitio web declarado en el alta y lanzar el análisis solo. Rastreo de varias páginas del dominio propio. Llevar al dueño del asistente a Preparación y dar entrada en la barra lateral a copiloto, pendientes y ensayo | Sin la medición no se sabe si la base del chat alcanza el 90 %. El resto es poner a la vista lo que ya funciona | M |
| **1. Catálogo desde Excel y desde documentos** | Lector de Excel en el servidor, mapeo de columnas, propuestas de ítems con aprobación en lote y procedencia por fila, para productos, servicios y menú. Propuestas de ítems desde documentos | Precio y existencia son lo que más preguntan los clientes y lo que hoy no se puede cargar sin teclear ítem por ítem | L |
| **2. Chat guiado, primera versión** | Conductor guiado por la especificación, tarjetas de confirmación, preguntas con respuesta rápida, texto y archivos (web, PDF, Word, Excel), ensayo corto y salida. Reemplaza el paso 0 del asistente | Es la experiencia que pidió el dueño; con las fases 0 y 1 ya tiene qué mostrar | L |
| **3. Fotos y voz** | Foto de menú, lista de precios u horario y PDF escaneado, con confirmación visual por cifra. Fotos de producto asociadas a ítems. Nota de voz | Amplía quién puede usar el chat (el que no tiene Excel ni web). Va después porque su validación es la más delicada | M a L |
| **4. Bucle vivo** | Las preguntas pendientes llegan al dueño por su canal. Plantilla de Meta para avisar al cliente fuera de las 24 horas. Guardar como dato una respuesta de una vez. Actualizar el catálogo por diferencias. Ensayo automático tras cambios grandes. Control de salida aplicado | Mantiene la confianza después del primer día, que es donde los casos publicados muestran la mayor ganancia | M |
| **5. Modo detallado reordenado** | «Lo que sabe {Nombre}» como un solo lugar; las pantallas viejas escriben por `BusinessFactsService` y se retiran las proyecciones; origen visible en cada dato | Reduce las 8 a 10 pantallas. Va al final porque no agrega capacidad, solo orden, y toca el retiro pendiente de R3b | L |
| Más adelante | Proponer datos desde el historial de conversaciones del negocio; aprender de respuestas humanas con revisión; salida gradual por canal o público | Dependen de tener clientes reales | — |

### Decisiones que necesita el dueño antes de empezar

1. **Aprobación en lote del catálogo.** ADR 0012 pide aprobar una por una. Se propone permitir el lote para ítems de catálogo con las filas dudosas fuera del lote. Requiere enmendar el ADR.
2. **Leer el sitio web propio sin depender del plan** durante el onboarding, con un tope de páginas. Es un costo de plataforma.
3. **Tope de costo por tenant y por plan** para extracción y visión.
4. **El chat reemplaza el paso 0 del asistente**, o convive con él durante una transición.
5. **El ensayo como condición blanda de salida:** hoy es consultivo. Se propone mostrarlo siempre antes de publicar sin bloquear.
6. **Dónde se prueba.** No hay producción; habría que decidir si se valida en el entorno provisional o se espera al de AWS.

### Cómo sabremos que funciona

- Tiempo del dueño hasta «listo» o «listo con límites», con un dueño real por tipo de negocio. Referencia: 12 a 13 minutos de una persona experta (ADR 0031).
- Porcentaje de propuestas aprobadas sin editar, y porcentaje de datos aprobados que luego resultan incorrectos. Meta de precisión: 90 % (ADR 0012).
- Tasa de aciertos y pass^3 del ensayo con datos cargados por el chat, comparada con el 94 % y 91 % de los tenants de prueba.
- Preguntas pendientes por cada 100 conversaciones a los 7 y a los 30 días.

## Fuentes internas

`docs/domain/onboarding-experience-design-2026-09.md`, `docs/decisions/previas/onboarding-decisions-2026-09.md`, `docs/domain/business-readiness-runtime.md`, ADR 0010 a 0016, 0018, 0024, 0025 y 0031, `docs/archive/2026-09-onboarding/onboarding-experience-plan-v2-2026-09.md`, y el código citado en cada tabla.
