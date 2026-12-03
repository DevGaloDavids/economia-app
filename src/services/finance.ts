import { supabase } from "../lib/supabase";
import { formatYearMonth, formatShortMonth } from "../utils/formatters";

// CONFIGURACIONES FIJAS
const CUENTAS_ULTIMO_SALDO = ["Revolut", "Axa"];
const ORDEN_CUENTAS = [
  "Revolut",
  "Efectivo",
  "Pulse",
  "Trade",
];
const CONFIGURACION_DEUDAS = [
  { subcategoria: "Moto", importeInicial: 8910.63, cuotasTotales: 48
   },
];

function calcularDeudasPendientes(
  movimientos: { importe: number | string; subcategoria_id: string | null }[],
) {
  return CONFIGURACION_DEUDAS.map((deuda) => {
    const pagos = movimientos.filter(
      (movimiento) => movimiento.subcategoria_id === deuda.subcategoria,
    );
    const cuotasPagadas = pagos.length;
    const importePagado = pagos.reduce(
      (total, pago) => total + (Number(pago.importe) || 0),
      0,
    );

    return {
      ...deuda,
      cuotasPagadas,
      cuotasRestantes: Math.max(deuda.cuotasTotales - cuotasPagadas, 0),
      importePagado,
      deudaPendiente: Math.max(deuda.importeInicial - importePagado, 0),
      porcentajePagado:
        deuda.cuotasTotales > 0
          ? Math.min(
              Math.round((cuotasPagadas / deuda.cuotasTotales) * 100),
              100,
            )
          : 0,
    };
  });
}

// 1. Obtener el patrimonio de cuentas e inversiones
export async function getPatrimonioData() {
  const [
    { data: registrosCuentas, error: errorCuentas },
    { data: registrosInversiones, error: errorInversiones },
    { data: registrosDeudas, error: errorDeudas },
  ] = await Promise.all([
    supabase
      .from("Cuentas")
      .select("cuenta_id, importe, fecha, tipo")
      .neq("cuenta_id", "Revolut C.R.")
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase
      .from("Inversiones")
      .select("cuenta_id, importe, fecha, tipo")
      .eq("tipo", "Valor")
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase
      .from("Movimientos")
      .select("importe, subcategoria_id")
      .eq("tipo", "Gasto")
      .eq("categoria_id", "Deuda"),
  ]);

  if (errorCuentas) {
    throw new Error(`Error obteniendo cuentas para el patrimonio: ${errorCuentas.message}`);
  }
  if (errorInversiones) {
    throw new Error(`Error obteniendo inversiones para el patrimonio: ${errorInversiones.message}`);
  }
  if (errorDeudas) {
    throw new Error(`Error obteniendo deudas para el patrimonio: ${errorDeudas.message}`);
  }

  const saldosPorCuenta: Record<string, number> = {};

  (registrosCuentas || []).filter((reg) => reg.cuenta_id !== "Axa").forEach((reg) => {
    const nombreCuenta = reg.cuenta_id;
    const cantidad = Number(reg.importe) || 0;
    const tipo = reg.tipo;

    if (CUENTAS_ULTIMO_SALDO.includes(nombreCuenta)) {
      // Como vienen ordenados de más reciente a más antiguo, el primer registro que leamos es el último ingresado
      if (saldosPorCuenta[nombreCuenta] === undefined) {
        saldosPorCuenta[nombreCuenta] = cantidad;
      }
    } else {
      if (saldosPorCuenta[nombreCuenta] === undefined) {
        saldosPorCuenta[nombreCuenta] = 0;
      }

      if (tipo === "Ingreso") {
        saldosPorCuenta[nombreCuenta] += cantidad;
      } else {
        saldosPorCuenta[nombreCuenta] -= cantidad;
      }
    }
  });

  const saldosPorInversion: Record<string, number> = {};
  (registrosInversiones || []).forEach((reg) => {
    const nombreInversion = reg.cuenta_id;
    if (saldosPorInversion[nombreInversion] === undefined) {
      saldosPorInversion[nombreInversion] = Number(reg.importe) || 0;
    }
  });

  const listaCuentasDesglose = Object.entries(saldosPorCuenta)
    .map(([nombre, saldo]) => ({ nombre, saldo }))
    .sort((a, b) => {
      const posA = ORDEN_CUENTAS.indexOf(a.nombre);
      const posB = ORDEN_CUENTAS.indexOf(b.nombre);
      return (posA === -1 ? 99 : posA) - (posB === -1 ? 99 : posB);
    });

  const listaInversionesDesglose = Object.entries(saldosPorInversion)
    .map(([nombre, saldo]) => ({ nombre, saldo }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  const patrimonioCuentas = Object.values(saldosPorCuenta).reduce(
    (acc, saldo) => acc + saldo,
    0
  );
  const patrimonioInversiones = Object.values(saldosPorInversion).reduce(
    (acc, saldo) => acc + saldo,
    0
  );
  const listaDeudasDesglose = calcularDeudasPendientes(registrosDeudas || []);
  const deudaPendienteTotal = listaDeudasDesglose.reduce(
    (total, deuda) => total + deuda.deudaPendiente,
    0,
  );

  return {
    patrimonioTotal:
      patrimonioCuentas + patrimonioInversiones - deudaPendienteTotal,
    listaCuentasDesglose,
    listaInversionesDesglose,
    listaDeudasDesglose,
    deudaPendienteTotal,
  };
}

// 2. Obtener balance total y remanente de compras
export async function getBalanceData() {
  const { data: movimientos } = await supabase
    .from("Movimientos")
    .select("importe, tipo, categoria_id")
    .neq("categoria_id", "Deuda");

  const listaMovimientos = movimientos || [];

  const balanceMovimientos = listaMovimientos.reduce((acc, mov) => {
    const cantidad = Number(mov.importe) || 0;
    return mov.tipo === "Ingreso" ? acc + cantidad : acc - cantidad;
  }, 0);

  const { data: gastosFijosPendientes } = await supabase
    .from("GastosFijos")
    .select("cantidad")
    .eq("gastado", false);

  const totalGastosFijosPendientes = (gastosFijosPendientes || []).reduce(
    (acc, gf) => acc + (Number(gf.cantidad) || 0),
    0
  );

  const balanceTotalFinal = balanceMovimientos + totalGastosFijosPendientes;

  const disponibleCompras = listaMovimientos
    .filter((mov) => mov.categoria_id === "Compras")
    .reduce((acc, mov) => {
      const cantidad = Number(mov.importe) || 0;
      return mov.tipo === "Ingreso" ? acc + cantidad : acc - cantidad;
    }, 0);

  return { balanceTotalFinal, disponibleCompras };
}

// 3. Obtener lista de gastos fijos pendientes
export async function getGastosPendientesData() {
  const { data: listaGastosPendientes } = await supabase
    .from("GastosFijos")
    .select("concepto_id, cantidad")
    .eq("gastado", false);

  return (listaGastosPendientes || []).map((g) => ({
    concepto: g.concepto_id,
    cantidad: g.cantidad,
  }));
}

// 4. Obtener los últimos 50 registros de cualquier cuenta
export async function getTarjetaData(nombreCuenta: string) {
  const { data: registros } = await supabase
    .from("Cuentas")
    .select("importe, fecha, tipo")
    .eq("cuenta_id", nombreCuenta)
    .order("fecha", { ascending: false })
    .order("created_at", { ascending: false }); // 👈 Desempate por timestamp preciso

  const lista = registros || [];
  if (lista.length === 0) {
    return { saldoActual: 0, historial50: [] };
  }

  const esUltimoSaldo = CUENTAS_ULTIMO_SALDO.includes(nombreCuenta);

  let saldoActual = 0;
  let historial50: { importe: number; fecha: string }[] = [];

  if (esUltimoSaldo) {
    // Al estar ordenado por fecha + created_at descendente, el índice 0 es el verdaderamente más reciente
    saldoActual = Number(lista[0].importe) || 0;

    historial50 = lista.slice(0, 50).reverse().map((reg) => ({
      importe: Number(reg.importe) || 0,
      fecha: reg.fecha,
    }));
  } else {
    const cronologico = [...lista].reverse();
    let saldoAcumulado = 0;

    const historialEvolucion = cronologico.map((reg) => {
      const cantidad = Number(reg.importe) || 0;

      if (reg.tipo === "Ingreso") {
        saldoAcumulado += cantidad;
      } else {
        saldoAcumulado -= cantidad;
      }

      return {
        importe: saldoAcumulado,
        fecha: reg.fecha,
      };
    });

    saldoActual = saldoAcumulado;
    historial50 = historialEvolucion.slice(-50);
  }

  return { saldoActual, historial50 };
}

export async function getTarjetaInversionData(nombreInversion: string) {
  const { data: registros, error } = await supabase
    .from("Inversiones")
    .select("importe, fecha, tipo, created_at")
    .eq("cuenta_id", nombreInversion)
    .in("tipo", ["Valor", "Ingreso"])
    .order("fecha", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(
      `Error obteniendo los datos de la inversión ${nombreInversion}: ${error.message}`
    );
  }

  let saldoActual = 0;
  let ultimoValor: number | undefined;
  let totalInvertido = 0;
  const historial: {
    importe: number;
    comparison: number;
    fecha: string;
  }[] = [];

  for (const registro of registros || []) {
    const importe = Number(registro.importe) || 0;

    if (registro.tipo === "Ingreso") {
      totalInvertido += importe;
    } else if (registro.tipo === "Valor") {
      ultimoValor = importe;
      saldoActual = importe;
    }

    if (ultimoValor !== undefined) {
      historial.push({
        importe: ultimoValor,
        comparison: totalInvertido,
        fecha: registro.fecha,
      });
    }
  }

  return {
    saldoActual,
    totalInvertido,
    historial50: historial.slice(-50),
  };
}

// 5. Obtener datos para la tarjeta principal de Compras
export async function getComprasData() {
  const { data: movsCompras } = await supabase
    .from("Movimientos")
    .select("*")
    .eq("categoria_id", "Compras")
    .order("fecha", { ascending: false })
    .order("created_at", { ascending: false });

  const todos = movsCompras || [];

  let totalGastos = 0;
  const desgloseGastos: Record<string, number> = {
    Alimentacion: 0,
    Suplementacion: 0,
    Salud: 0,
    Hogar: 0,
  };

  const restanteCompras = todos.reduce((acc, m) => {
    const cantidad = Number(m.importe) || 0;
    if (m.tipo === "Ingreso") return acc + cantidad;

    totalGastos += cantidad;
    if (m.subcategoria_id && m.subcategoria_id in desgloseGastos) {
      desgloseGastos[m.subcategoria_id] += cantidad;
    }
    return acc - cantidad;
  }, 0);

  const porcentajes = {
    alimentacion: totalGastos > 0
      ? Math.round((desgloseGastos.Alimentacion / totalGastos) * 100)
      : 0,
    suplementacion: totalGastos > 0
      ? Math.round((desgloseGastos.Suplementacion / totalGastos) * 100)
      : 0,
    salud: totalGastos > 0
      ? Math.round((desgloseGastos.Salud / totalGastos) * 100)
      : 0,
    hogar: totalGastos > 0
      ? Math.round((desgloseGastos.Hogar / totalGastos) * 100)
      : 0,
  };

  return { restanteCompras, porcentajes };
}

// 6. Obtener datos para la tarjeta de Transporte
export async function getTransporteData() {
  const { data: movimientos } = await supabase
    .from("Movimientos")
    .select("importe, tipo, subcategoria_id")
    .eq("categoria_id", "Transporte");

  const movs = movimientos || [];

  let totalGastos = 0;
  const desgloseGastos: Record<string, number> = {
    gasolina: 0,
    transporte: 0,
    motos_bicis: 0,
    limpiezas: 0,
  };

  const restanteTransporte = movs.reduce((acc, m) => {
    const cantidad = Number(m.importe) || 0;
    const subcat = m.subcategoria_id;

    if (m.tipo === "Ingreso") {
      return acc + cantidad;
    } else {
      totalGastos += cantidad;

      if (subcat === "Gasolina") desgloseGastos.gasolina += cantidad;
      else if (subcat === "Bici/moto" || subcat === "Motos/bicis") desgloseGastos.motos_bicis += cantidad;
      else if (subcat === "Limpieza/aire") desgloseGastos.limpiezas += cantidad;
      else desgloseGastos.transporte += cantidad;

      return acc - cantidad;
    }
  }, 0);

  const porcentajes = {
    gasolina: totalGastos > 0 ? Math.round((desgloseGastos.gasolina / totalGastos) * 100) : 0,
    transporte: totalGastos > 0 ? Math.round((desgloseGastos.transporte / totalGastos) * 100) : 0,
    motos_bicis: totalGastos > 0 ? Math.round((desgloseGastos.motos_bicis / totalGastos) * 100) : 0,
    limpiezas: totalGastos > 0 ? Math.round((desgloseGastos.limpiezas / totalGastos) * 100) : 0,
  };

  return { restanteTransporte, porcentajes };
}

// 8. Función genérica para servicios con gráfico de 6 meses
async function getServicioData(nombreCategoria: string) {
  const { data: movimientos } = await supabase
    .from("Movimientos")
    .select("*")
    .eq("categoria_id", nombreCategoria)
    .order("fecha", { ascending: false });

  const movs = movimientos || [];

  const restante = movs.reduce((acc, m) => {
    const cantidad = Number(m.importe) || 0;
    return m.tipo === "Ingreso" ? acc + cantidad : acc - cantidad;
  }, 0);

  const now = new Date();
  const ultimos6Meses: { key: string; label: string; gasto: number }[] = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    ultimos6Meses.push({
      key: formatYearMonth(d),
      label: formatShortMonth(d),
      gasto: 0,
    });
  }

  movs.forEach((m) => {
    if (!m.fecha) return;

    const fechaStr = String(m.fecha);
    const match = fechaStr.match(/^(\d{4})-(\d{2})/);
    const key = match ? `${match[1]}-${match[2]}` : formatYearMonth(new Date(m.fecha));

    if (m.tipo !== "Ingreso") {
      const mesObj = ultimos6Meses.find((item) => item.key === key);
      if (mesObj) {
        mesObj.gasto += Number(m.importe) || 0;
      }
    }
  });

  const maxGasto = Math.max(...ultimos6Meses.map((m) => m.gasto), 1);

  const historiaGrafica = ultimos6Meses.map((m) => ({
    label: m.label,
    gasto: m.gasto,
    porcentajeAltura: Math.round((m.gasto / maxGasto) * 100),
  }));

  return { restante, historiaGrafica };
}

// 9. Datos específicos para Luz
export async function getLuzData() {
  return await getServicioData("Luz");
}

// 10. Datos específicos para Agua
export async function getAguaData() {
  return await getServicioData("Agua");
}

// 11. Auxiliar para obtener el saldo de cualquier categoría exacta
export async function getAcumuladoData(nombreCategoria: string) {
  const { data: movimientos } = await supabase
    .from("Movimientos")
    .select("importe, tipo")
    .eq("categoria_id", nombreCategoria);

  const movs = movimientos || [];

  const restante = movs.reduce((acc, m) => {
    const cantidad = Number(m.importe) || 0;
    return m.tipo === "Ingreso" ? acc + cantidad : acc - cantidad;
  }, 0);

  return { restante };
}

// 12. Obtener estado de Gastos Fijos reales
export async function getGastosFijosData() {
  const { data: gastosFijos, error } = await supabase
    .from("GastosFijos")
    .select("concepto_id, cantidad, gastado, clase");

  if (error) {
    console.error("Error al obtener gastos fijos:", error);
  }

  const lista = gastosFijos || [];

  const estadoGastosFijos = lista.map((g) => ({
    concepto: String(g.concepto_id || ""),
    importeReal: Number(g.cantidad) || 0,
    pagado: Boolean(g.gastado),
    categoria: String(g.clase || "Otros"),
  }));

  const totalEstimado = estadoGastosFijos.reduce((acc, g) => acc + g.importeReal, 0);
  const totalPagado = estadoGastosFijos.filter((g) => g.pagado).reduce((acc, g) => acc + g.importeReal, 0);
  const pendiente = totalEstimado - totalPagado;

  return { estadoGastosFijos, totalEstimado, totalPagado, pendiente };
}

export async function getPrestamoMotoData() {
  const { data: pagos, error } = await supabase
    .from("Movimientos")
    .select("importe, subcategoria_id")
    .eq("tipo", "Gasto")
    .eq("categoria_id", "Deuda");

  if (error) {
    throw new Error(
      `Error obteniendo los pagos del préstamo de la moto: ${error.message}`,
    );
  }

  const prestamoMoto = calcularDeudasPendientes(pagos || []).find(
    (deuda) => deuda.subcategoria === "Moto",
  );
  if (!prestamoMoto) {
    throw new Error("No se encontró la configuración del préstamo de la moto.");
  }

  return prestamoMoto;
}