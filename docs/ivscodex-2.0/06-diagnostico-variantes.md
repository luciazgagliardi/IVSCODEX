# IVS Codex 2.0 — Diagnóstico de variantes de consulta

Base técnica: 230444cd750adec60b6fd68d8a1f5806a6271066 (PR #77 integrado).
CI de base: https://github.com/luciazgagliardi/IVSCODEX/actions/runs/45710493170

## Objetivo

La batería v1.2.0 tiene ocho consultas principales y dieciséis variantes que no se ejecutaban en las pruebas anteriores. El diagnóstico nuevo ejecuta las 24 formulaciones mediante el filtro real y el índice temporal, con el mismo corpus provisional. Registra IDs recuperados, positivos omitidos, negativos recuperados, registros sin etiqueta y duplicados, por formulación y capa. No modifica las consultas para que coincidan artificialmente.

`cd backend && node --test test/corpusVariantes.prueba.js`

Las ocho formulaciones principales conservan sus aserciones estrictas. Las variantes se informan como diagnóstico exploratorio, sin convertir una prueba de ejecución verde en aceptación de recuperación. Una omisión o un negativo recuperado requiere análisis y revisión jurídica; el informe TAP registra ambos. Ninguno de los casos adquiere elegibilidad para métricas. El texto completo en el campo sumario no reproduce los campos de los portales; no se valida ranking global, paginación, latencia ni conectores externos.

## Seguridad de ejecución

El workflow antiguo registró la ejecución de push fallida https://github.com/luciazgagliardi/IVSCODEX/actions/runs/45710490702 con cero jobs. Se propone un disparador explícito para push en la rama técnica, y validación de sintaxis también en PR hacia ella. El job de red tiene una URL de Azure de producción fija; queda limitado a ejecución manual desde main. La concurrencia se separa por ref y evento. No se ejecuta el diagnóstico de red en 2.0.

## Fuentes pendientes

La nueva comprobación del boletín oficial de noviembre de 2025 confirma el expediente SAL 44430/25-0 y fecha 05/11/2025 de Pompeya, pero no se obtuvo el destino individual del hipervínculo. Berro tampoco cuenta con localizador primario directo verificado. No se promueve ningún candidato ni se altera el corpus.

## Estado de aceptación

Pendiente de CI del nuevo commit y revisión jurídica independiente. Sin despliegue, sin cambio de main, sin contacto con Azure ni acervo persistente.

## Hallazgos preliminares del 28/11/2026

Reproducción independiente de las reglas de coincidencia estricta (normalización de tildes, raíces de seis caracteres y coincidencia numérica completa) sobre los ocho fixtures de la base 230444c. No ejecuta el módulo real ni el índice, no incluye la reparación de mojibake y no sustituye el nuevo diagnóstico CI.

- 8/8 formulaciones principales con conjunto exacto.
- 12/16 variantes con conjunto exacto según las etiquetas provisionales.
- 3 variantes omiten el positivo y 2 recuperan un negativo (una presenta ambos defectos).

| Caso | Variante | Observación |
|---|---|---|
| REC-MZA-LAB-001 | despido y trato discriminatorio de una trabajadora bancaria | Omite Berro (raíz bancar ausente); incorpora Godoy |
| REC-MZA-FAM-001 | cómo se calcula la base de honorarios del abogado en una causa de alimentos definitivos | Recupera Codina y también Godoy |
| REC-MZA-CONS-001 | compré una cuna por internet y el transporte perdió el paquete | Omite Baldoni (raíz perdio ausente) |
| REC-MZA-CONS-002 | plan de ahorro de un vehículo con seguro y discusión sobre devolución de cuotas | Omite Garay (raíz discus ausente) |

No son métricas oficiales. Debe confirmarse el comportamiento en el módulo e índice reales con el nuevo test. No se deben retocar las variantes para forzar coincidencia: investigar expansión de equivalencias con anclaje jurídico, tratamiento de negaciones y verbos de hechos, y ruido de raíces presentes en citas o antecedentes. Comparar precisión y omisiones sin modificar las etiquetas antes de revisión independiente.

## Confirmación en CI y corrección de coherencia

CI de 83bfa51: https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46138199762 — 309/309, sintaxis frontend 8+10. Los logs del job 140958112135 confirman los cuatro casos problemáticos y muestran que el índice JSON, a diferencia del filtro estricto, recupera Baldoni y Garay mediante relajación silenciosa, incluyendo respectivamente uno y dos negativos. La ruta local anunciaba `aflojado:false` incluso en esa situación. El índice ahora exige todas las raíces por defecto; sólo el llamante que pida `aflojar:true` puede obtener la relajación. La búsqueda relajada numérica usa límites de dígitos, igual que la estricta. La batería compara filtro estricto, índice estricto, índice flexible y expansión de variantes verificadas por el vocabulario real, sin introducir equivalencias no verificadas ni retocar el corpus. Las omisiones del modo estricto siguen siendo brechas de recuperación, no se ocultan.

El workflow antiguo volvió a fallar sin jobs en 46138194494. Se amplió también el workflow independiente de sintaxis a las ramas auxiliares y PR de 2.0. No se da por resuelta la anomalía antigua hasta comprobar una ejecución real. La nueva CI queda pendiente de verificación.

## Aislamiento adicional del diagnóstico remoto (28/11/2026)

La CI del commit 5a191735568f09242c923a27c9a588ee0d82ac6f confirmó 311 pruebas aprobadas, ninguna fallida, y sintaxis del frontend validada (8 scripts inline y 10 archivos JS): https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46143203803. La validación de sintaxis separada también concluyó correctamente: https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46143203818. El workflow heredado `diagnosticar-en-vivo.yml` sigue fallando sin jobs en https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46143199828; por tanto no se presenta como validación superada ni se supone su causa raíz.

Para evitar disparadores automáticos redundantes en 2.0, el workflow heredado se restringe a `workflow_dispatch`. El job que consulta las fuentes permanece además limitado a `refs/heads/main`, de modo que un dispatch en una rama técnica no consulta los endpoints. La validación automática segura de sintaxis permanece en `validar-diagnostico-2.0.yml`. No se disparó el workflow manual, ni se consultó Azure o producción. Este cambio sólo vive en la rama aislada; no altera los workflows actualmente activos en main. La desaparición de nuevas ejecuciones fallidas del workflow heredado deberá comprobarse en futuros pushes, sin atribuirla a una corrección del error de GitHub sin diagnóstico de causa.

## Regresión de tokens numéricos en SQLite FTS5 (28/11/2026)

Se detectó una divergencia concreta: el filtro JSON ya exige coincidencia numérica completa, pero el generador FTS5 de la copia SQLite aplicaba prefijos a todos los términos. La consulta `artículo 13` generaba `"13"*`, que también recuperaba los artículos 130 y 2013 cuando coincidía la raíz de artículo. Se conserva el prefijo morfológico sólo para palabras y se usa el token exacto para números, también en exclusiones. La prueba aislada importa tres documentos sintéticos con artículos 13, 130 y 2013 y verifica recuperación diferenciada, sin tocar el corpus jurídico provisional. La búsqueda `alguna` conserva su semántica OR: puede recuperar documentos por el término textual «artículo», aunque no por el número. La nueva CI debe confirmar el resultado; no constituye una métrica de recuperación jurídica.

## Límite alfanumérico del filtro JSON (28/11/2026)

La CI del commit aa8c749 confirmó 313/313 pruebas y sintaxis de frontend (8 scripts inline, 10 archivos JS): https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46179659850. En una auditoría de paridad se detectó que el filtro JSON trataba `13` dentro de `A13B` como un número autónomo, a diferencia del tokenizador unicode61 de SQLite FTS5. Se restringe la coincidencia numérica a límites de token alfanumérico; se prueban modos `todas`, `alguna`, exclusiones y relajación explícita con datos sintéticos. No se cambian etiquetas jurídicas ni se atribuyen métricas oficiales. La CI del nuevo commit queda por comprobar.

## Evaluación del motor principal SQLite FTS5

Base 5e475a5: CI 314/314, https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46185154778. El diagnóstico anterior de variantes usaba principalmente JSON; no equivalía a la ruta de acervo SQLite. Se añade `backend/test/corpusSqlite.prueba.js` con dos bases SQLite estrictamente en memoria, esquema y función `paginaEn` reales, los ocho fixtures existentes y las 24 formulaciones. Compara cuatro recorridos: FTS estricto y expandido sin filtros de jurisdicción; FTS estricto y expandido con fuente y selector de fuero reales. Las aserciones comprueban conteo, unicidad, cursor, orden y vista rápida. Los resultados jurídicos se registran por consulta como diagnóstico, no como aceptación ni precisión oficial. La comparación usa textos íntegros en el campo sumario; no reproduce la distribución documental del acervo grande. Los filtros SC/CC/CT son fueros, no selección de una cámara individual; se conserva esta limitación. No altera el corpus, el índice persistente ni contacta producción. CI del nuevo commit pendiente.

## Paridad de raíces morfológicas FTS5 (28/11/2026)

CI de 1ec5c0a: 315/315, https://github.com/luciazgagliardi/IVSCODEX/actions/runs/46198616536. Los diagnósticos FTS identificaron seis omisiones de positivos. Reproducción independiente sobre los textos de los ocho fixtures: tres se deben a raíces de FTS demasiado largas: mantenimiento/manteniendo, calcula/cálculo, restitución/restituir. Se adopta el límite de seis caracteres de JSON en FTS5, manteniendo prefijos de token y números exactos. Las exclusiones usan el mismo criterio; frase exacta no se modifica. La prueba del corpus ahora exige recuperar esos tres positivos con los filtros operativos sin negativos. La reproducción preliminar sin filtros anticipa ruido adicional en Codina (Godoy), por lo que se registra también el diagnóstico sin filtros y no se presume mejora global. Las tres omisiones restantes (bancaria, perdió, discusión) no se resuelven mediante recorte de raíz. No se introducen equivalencias nuevas ni se alteran etiquetas. No se pretende paridad total: JSON usa subcadenas y expediente, FTS usa prefijos y otros campos. Pendiente de CI y evaluación de ruido y latencia en corpus mayor. Sin acceso a producción.
