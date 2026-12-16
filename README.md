# Mis Facturas

Programa de Windows para emitir **comprobantes electrónicos de Costa Rica (versión 4.4)**: factura, tiquete y nota de crédito.
Todo queda en la compu: la base de datos es un archivo local y las claves se guardan cifradas con la cuenta de Windows.

El motor (armar el XML 4.4, firmar con la llave, enviar y consultar a Hacienda, PDF) viene del sistema de
Almacén La Campiña, donde ya se probó contra Hacienda. Usa [@dojocoding/hacienda-sdk](https://github.com/DojoCodingLabs/hacienda-cr) (MIT).

## Instalar

1. Descargue **[MisFacturas-Setup.exe](https://github.com/JohanCubillo/misfacturas/releases/latest/download/MisFacturas-Setup.exe)** y ábralo.
   La primera vez Windows puede decir "Windows protegió su PC": *Más información* → *Ejecutar de todas formas*.
2. Queda el ícono **Mis Facturas** en el escritorio. Para actualizar, se baja e instala el nuevo de la misma forma; los datos no se pierden.

## Primeros pasos (Configuración)

1. **Sus datos de emisor**: escriba la cédula y toque *Buscar en Hacienda* (trae el nombre y las actividades). Complete cantón, distrito, dirección y correo.
2. **Hacienda**: en ATV (Comprobantes electrónicos) saque el usuario, la contraseña y la llave criptográfica (.p12) con su PIN,
   primero de **pruebas** y después de **producción**. Póngalos aquí y toque *Probar conexión*.
3. **Consecutivos**: si ya facturó con otro sistema, ponga el siguiente número.
4. **Correo** (opcional): con Gmail, `smtp.gmail.com`, puerto 465 y una *contraseña de aplicación*.
5. **El PDF**: su logo y una nota al pie (cuenta para depósitos, SINPE…).
6. **Respaldo**: escoja una carpeta de Google Drive u OneDrive; el programa deja una copia cada día.

Cuando todo funcione en pruebas, cambie a **Producción** en la sección Hacienda.

## Qué hace

- Factura y tiquete electrónico, con servicios guardados (CABYS y precio) y búsqueda en el catálogo CABYS de Hacienda.
- Clientes, con búsqueda por cédula en Hacienda (nombre y actividades).
- Firma, envía y consulta a Hacienda. Sin internet, lo deja pendiente y lo envía solo cuando vuelve la conexión.
- PDF con su logo; correo al cliente con el PDF, el XML firmado y la respuesta de Hacienda.
- Nota de crédito que anula un comprobante (código 01, o 13 si es error material de un mes anterior).
- Si Hacienda rechaza uno: *Corregir y volver a emitir* (el nuevo lo referencia con el código 16).
- **Gastos**: suba los XML de las facturas que le llegan de proveedores y contéstelas a Hacienda (aceptar, aceptar en parte o rechazar), indicando cuánto IVA se acredita. Se firma y envía igual que una factura (consecutivos 05, 06 y 07).
- Reporte del mes (ventas, notas, IVA por tarifa, gastos e IVA acreditable) y exportar PDF + XML del mes para el contador (con una carpeta *Gastos*).

## Dónde quedan los datos

- Base de datos: `%APPDATA%\Mis Facturas\misfacturas.db` (también se ve en Configuración → Respaldo).
- La contraseña de Hacienda, la llave .p12, el PIN y la clave del correo van cifrados con Windows (DPAPI):
  solo se pueden leer con su usuario de Windows en esa compu. Si cambia de compu, se restaura el respaldo y se vuelven a poner.

## Para programar

```
npm install          # (ELECTRON_SKIP_BINARY_DOWNLOAD=1 si solo va a correr las pruebas)
npm test             # flujo completo con una Hacienda de mentira y una llave de prueba
npm start            # abre el programa
npm run exe          # arma el instalador en salida/
```

- `src/motor/`: comprobantes 4.4 y PDF (de La Campiña).
- `src/main/`: base de datos (sql.js), facturas, correo, respaldo y lo que pide la pantalla (`manejadores.ts`).
- `ui/`: la pantalla (HTML, CSS y JS sin librerías).
- `tests/datos/llave-prueba.p12` es una llave **falsa** hecha con openssl (PIN 1234), solo para las pruebas.
- GitHub arma y prueba el instalador en cada cambio a `main` (Actions → *Programa de Windows*).
