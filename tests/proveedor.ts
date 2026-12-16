// Arma el XML de una factura "de un proveedor" (otra cédula) dirigida a Johan, para probar los gastos.
import { armarComprobante, type Emisor } from "../src/motor/comprobante.ts";

export const PROVEEDOR: Emisor = {
  tipo_id: "02", identificacion: "3101999888", nombre: "Ferretería y Suministros El Proveedor S.A.", nombre_comercial: null,
  actividad: "4752.1", provincia: "1", canton: "01", distrito: "01", otras_senas: "Calle 1", correo: "ventas@proveedor.com", telefono: null,
  sucursal: "001", terminal: "00001", proveedor_sistemas: "3101999888",
};

export function xmlProveedor(op: { numero: number; receptorId?: string; precio?: number; fecha?: Date }) {
  return armarComprobante({
    tipo: "01", numero: op.numero, emisor: PROVEEDOR, fecha: op.fecha,
    receptor: { tipo_id: "01", identificacion: op.receptorId ?? "702690236", nombre: "JOHAN ANTONIO CUBILLO SALAZAR", correo: "johan@ejemplo.com" },
    lineas: [{ detalle: "Licencia de software anual", cabys: "4523100000000", cantidad: 1, precio: op.precio ?? 56500, iva_codigo: "08" } as never],
    pagos: [{ metodo: "transferencia", monto: 1 }],
  });
}
