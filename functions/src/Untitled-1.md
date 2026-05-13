¡Muy buena pregunta! Lo que planteas es un caso clásico de “cálculo de saldo disponible” en sistemas transaccionales, y tu preocupación es válida: si la tabla de solicitudes (por ejemplo, wage_requests o transactions) crece mucho, calcular el saldo disponible haciendo un “scan” de todas las solicitudes del empleado en cada petición puede volverse lento y costoso.

Aquí tienes opciones y recomendaciones para escalar bien y mantener la lógica consistente:

1. Cálculo en tiempo real (lo que describes)
Ventaja: Siempre es exacto y no requiere lógica extra.
Desventaja: Si la tabla crece mucho, la consulta puede ser lenta (aunque Firestore permite índices compuestos, sigue siendo costoso si hay miles de registros por empleado/periodo).
2. Mantener un saldo acumulado (denormalización)
Cómo:
Guarda en el documento del empleado (o en un documento aparte por periodo) el saldo disponible o el total solicitado.
Cada vez que se crea/actualiza/cancela una solicitud, actualiza ese campo con una Cloud Function (trigger onCreate, onUpdate, onDelete).
Ventaja:
Leer el saldo es instantáneo (una sola lectura).
Escala muy bien.
Desventaja:
Debes manejar la consistencia (por ejemplo, si una función falla, podrías tener que recalcular el saldo).
Puede haber condiciones de carrera si dos solicitudes se procesan al mismo tiempo (usa transacciones de Firestore para evitarlo).
3. Cálculo por periodo (filtrar por periodo)
Si el saldo se reinicia cada periodo, filtra las solicitudes solo del periodo actual (usando un índice compuesto en Firestore: employeeId + periodo).
Ventaja:
Solo escaneas las solicitudes relevantes, no todas.
Desventaja:
Si el periodo es largo y hay muchas solicitudes, el problema persiste, aunque mitigado.
4. Batching y paginación
Si tienes que escanear muchas solicitudes, usa paginación y suma por lotes, pero esto solo retrasa el problema.
5. Uso de BigQuery para reportes históricos
Si necesitas reportes históricos o agregados complejos, exporta los datos a BigQuery y haz los cálculos ahí (no para el saldo en tiempo real, pero sí para análisis).
Recomendación práctica para tu caso
Mejor opción:
Usa la estrategia 2: mantén un saldo acumulado (o total solicitado) en un documento aparte (por empleado y periodo).
Cada vez que se crea/actualiza/cancela una solicitud, actualiza ese campo usando una Cloud Function con transacciones.
Así, para saber cuánto puede pedir el usuario, solo lees ese documento y haces una resta rápida.
Complementa:
Si el saldo depende del periodo, mantén el saldo por periodo (ejemplo: /employee_balances/{employeeId}_{periodId}).
Ejemplo de estructura sugerida
Cada vez que se crea una solicitud, actualiza requested y available en una transacción.
¿Qué pasa si hay concurrencia?
Usa transacciones de Firestore para leer y actualizar el saldo en un solo paso, así evitas condiciones de carrera.
Resumen
No escanees toda la tabla en cada petición si esperas mucho volumen.
Mantén un saldo acumulado y actualízalo con triggers.
Usa transacciones para consistencia.
Filtra por periodo si aplica.