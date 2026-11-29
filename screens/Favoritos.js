import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { useAuth } from "../src/context/AuthContext";
import { obtenerAtracciones } from "../src/services/atraccionesService";
import { obtenerComidas } from "../src/services/comidasService";
import { obtenerEspectaculos } from "../src/services/espectaculosService";
import { COLORES as C } from "../src/styles/paleta";

const CATALOGOS = [
  {
    nombre: "Atracciones",
    cargar: obtenerAtracciones,
    ruta: "DetalleAtraccion",
    parametro: "atraccion",
  },
  {
    nombre: "Espectáculos",
    cargar: obtenerEspectaculos,
    ruta: "DetalleEspectaculo",
    parametro: "espectaculo",
  },
  {
    nombre: "Comidas",
    cargar: obtenerComidas,
    ruta: "DetalleComida",
    parametro: "comida",
  },
];

export default function Favoritos({ navigation }) {
  const { cuenta } = useAuth();
  return <ListaFavoritos key={cuenta.uid} uid={cuenta.uid} navigation={navigation} />;
}

function ListaFavoritos({ uid, navigation }) {
  const insets = useSafeAreaInsets();
  const clave = `@inkapark/favoritos/v1/${uid}`;

  const [favoritos, setFavoritos] = useState([]);
  const [catalogo, setCatalogo] = useState([]);
  const [explorando, setExplorando] = useState(false);
  const [localListo, setLocalListo] = useState(false);
  const [leyendoLocal, setLeyendoLocal] = useState(true);
  const [cargandoCatalogo, setCargandoCatalogo] = useState(true);
  const [errorCatalogo, setErrorCatalogo] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [guardando, setGuardando] = useState(false);

  const montado = useRef(false);
  const escritura = useRef(false);

  async function cargarFavoritos() {
    setLeyendoLocal(true);
    setMensaje("");

    try {
      const datos = JSON.parse((await AsyncStorage.getItem(clave)) ?? "[]");

      if (
        !Array.isArray(datos) ||
        datos.some((item) =>
          typeof item?.id !== "string" ||
          typeof item.nombre !== "string" ||
          !CATALOGOS.some(({ nombre }) => nombre === item.categoria)
        )
      ) {
        throw new Error("Formato de favoritos inválido.");
      }

      if (montado.current) {
        setFavoritos(datos);
        setLocalListo(true);
      }
    } catch {
      if (montado.current) setMensaje("No se pudieron abrir tus favoritos.");
    } finally {
      if (montado.current) setLeyendoLocal(false);
    }
  }

  async function cargarCatalogo() {
    setCargandoCatalogo(true);
    setErrorCatalogo("");

    const resultados = await Promise.allSettled(CATALOGOS.map(({ cargar }) => cargar()));
    if (!montado.current) return;

    setCatalogo(
      resultados.flatMap((resultado, indice) =>
        resultado.status === "fulfilled"
          ? resultado.value.map((item) => ({
              id: `${CATALOGOS[indice].parametro}:${item.id}`,
              nombre: item.nombre,
              categoria: CATALOGOS[indice].nombre,
              ruta: CATALOGOS[indice].ruta,
              parametro: CATALOGOS[indice].parametro,
              item,
            }))
          : []
      )
    );

    if (resultados.some(({ status }) => status === "rejected")) {
      setErrorCatalogo("Algunos catálogos no están disponibles. Puedes volver a cargarlos.");
    }

    setCargandoCatalogo(false);
  }

  useEffect(() => {
    montado.current = true;
    void cargarFavoritos();
    void cargarCatalogo();

    return () => {
      montado.current = false;
    };
  }, [clave]);

  async function cambiarFavorito({ id, nombre, categoria }) {
    if (!localListo || escritura.current) return;

    escritura.current = true;
    setGuardando(true);
    setMensaje("");

    const siguiente = favoritos.some((item) => item.id === id)
      ? favoritos.filter((item) => item.id !== id)
      : [...favoritos, { id, nombre, categoria }];

    try {
      await AsyncStorage.setItem(clave, JSON.stringify(siguiente));
      if (montado.current) setFavoritos(siguiente);
    } catch {
      if (montado.current) setMensaje("No se pudo guardar el cambio. Inténtalo nuevamente.");
    } finally {
      escritura.current = false;
      if (montado.current) setGuardando(false);
    }
  }

  const lista = explorando ? catalogo : favoritos;

  return (
    <ScrollView
      style={s.pantalla}
      contentContainerStyle={[s.contenido, { paddingTop: Math.max(insets.top, 18) }]}
    >
      <View style={s.encabezado}>
        <IconButton
          icon="chevron-left"
          iconColor={C.crema}
          accessibilityLabel="Volver al perfil"
          onPress={() => navigation.goBack()}
        />
        <Text style={s.titulo}>Favoritos</Text>
      </View>

      <Button
        mode="outlined"
        icon={explorando ? "heart" : "heart-plus-outline"}
        textColor={C.doradoClaro}
        onPress={() => setExplorando(!explorando)}
      >
        {explorando ? "Ver guardados" : "Agregar favoritos"}
      </Button>

      {!!mensaje && <Text accessibilityRole="alert" style={s.texto}>{mensaje}</Text>}

      {!leyendoLocal && !localListo && (
        <Button textColor={C.doradoClaro} onPress={cargarFavoritos}>
          Reintentar
        </Button>
      )}

      {!!errorCatalogo && (
        <View style={s.fila}>
          <Text style={[s.texto, s.flex]}>{errorCatalogo}</Text>
          <Button textColor={C.doradoClaro} onPress={cargarCatalogo}>Recargar</Button>
        </View>
      )}

      {(leyendoLocal || (explorando && cargandoCatalogo)) && (
        <ActivityIndicator color={C.dorado} />
      )}

      {localListo && !explorando && favoritos.length === 0 && (
        <Text style={s.texto}>Pulsa Agregar favoritos para elegir qué quieres guardar.</Text>
      )}

      {localListo && explorando && !cargandoCatalogo && !errorCatalogo && catalogo.length === 0 && (
        <Text style={s.texto}>El catálogo está vacío.</Text>
      )}

      {localListo && lista.map((entrada) => {
        const guardado = favoritos.some(({ id }) => id === entrada.id);
        const detalle = explorando ? entrada : catalogo.find(({ id }) => id === entrada.id);

        return (
          <View key={entrada.id} style={s.fila}>
            <View style={s.flex}>
              <Text style={s.nombre}>{entrada.nombre}</Text>
              <Text style={s.texto}>{entrada.categoria}</Text>

              {detalle && (
                <Button
                  compact
                  textColor={C.doradoClaro}
                  style={s.detalle}
                  onPress={() =>
                    navigation.getParent()?.navigate("Inicio", {
                      screen: detalle.ruta,
                      params: { [detalle.parametro]: detalle.item },
                    })
                  }
                >
                  Ver detalle
                </Button>
              )}
            </View>

            <IconButton
              icon={guardado ? "heart" : "heart-outline"}
              iconColor={C.doradoClaro}
              accessibilityLabel={`${guardado ? "Quitar" : "Guardar"} ${entrada.nombre}`}
              accessibilityState={{ selected: guardado }}
              disabled={guardando}
              onPress={() => cambiarFavorito(entrada)}
            />
          </View>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  pantalla: { flex: 1, backgroundColor: C.fondo },
  contenido: { paddingHorizontal: 18, paddingBottom: 30, gap: 14 },
  encabezado: { flexDirection: "row", alignItems: "center" },
  titulo: { color: C.crema, fontSize: 26, fontWeight: "bold" },
  flex: { flex: 1 },
  fila: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: C.tarjeta,
    borderRadius: 14,
    padding: 12,
  },
  nombre: { color: C.crema, fontSize: 16, fontWeight: "bold" },
  texto: { color: C.textoSecundario, lineHeight: 20 },
  detalle: { alignSelf: "flex-start" },
});