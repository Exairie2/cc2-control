// Elegoo CC2 LAN protocol constants. Derived from reading the cc2-openwebui source;
// verify against a real printer (see README "Protocol notes").
export const M = {
  GET_DEVICE_INFO: 1001,
  GET_FULL_STATUS: 1002,
  START_PRINT: 1020,
  PAUSE_PRINT: 1021,
  STOP_PRINT: 1022,
  RESUME_PRINT: 1023,
  HOME_AXES: 1026,
  JOG_AXIS: 1027,
  SET_TEMPERATURE: 1028, // params: { extruder: N } or { heater_bed: N } (community-documented; verify)
  SET_LED: 1029,
  SET_FAN: 1030,
  SET_SPEED_MODE: 1031,
  GET_PRINT_HISTORY: 1036,
  GET_FILE_LIST: 1044,
  GET_FILE_THUMBNAIL: 1045,
  GET_FILE_INFO: 1046,
  SET_AMS_AUTO_REFILL: 2004,
  GET_AMS_INFO: 2005,
  STATUS_PUSH: 6000,
};

export const topics = (printerId, clientId) => ({
  register: `elegoo/${printerId}/api_register`,
  registerResponse: `elegoo/${printerId}/${clientId}_req/register_response`,
  request: `elegoo/${printerId}/${clientId}/api_request`,
  response: `elegoo/${printerId}/${clientId}/api_response`,
  status: `elegoo/${printerId}/api_status`,
});

/** Discovery: the printer id is the 2nd segment of any elegoo/<id>/... topic. */
export function printerIdFromTopic(topic) {
  const p = topic.split('/');
  if (p[0] !== 'elegoo' || !p[1]) return null;
  if (p.length === 3 && p[2] === 'api_status') return p[1];
  if (p.length === 4 && (p[3] === 'api_request' || p[3] === 'api_response')) return p[1];
  return null;
}

export const DISCOVERY_TOPICS = ['elegoo/+/+/api_request', 'elegoo/+/+/api_response', 'elegoo/+/api_status'];
