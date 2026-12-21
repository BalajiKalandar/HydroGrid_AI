import mqtt from "mqtt";

/** Simulated-telemetry/event channel. Publication always happens after the database commit. */
export interface EventPublisher {
  publish(topic: string, payload: unknown): Promise<void>;
  close(): Promise<void>;
}

export const runTopic = (runId: string) => `hydrogrid/HG-001/simulation/runs/${runId}`;

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms))]);
}

export function mqttPublisher(url: string, timeoutMs: number): EventPublisher {
  let client: mqtt.MqttClient | undefined;
  async function connected() {
    if (client?.connected) return client;
    client?.end(true);
    client = await withTimeout(mqtt.connectAsync(url, { connectTimeout: timeoutMs, reconnectPeriod: 0 }), timeoutMs, "MQTT connect");
    return client;
  }
  return {
    async publish(topic, payload) {
      const c = await connected();
      await withTimeout(c.publishAsync(topic, JSON.stringify(payload), { qos: 1 }), timeoutMs, "MQTT publish");
    },
    async close() {
      await client?.endAsync();
    },
  };
}
