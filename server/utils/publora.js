const axios = require('axios');

const BASE_URL = 'https://api.publora.com/api/v1';

/**
 * Create an axios instance authenticated with the given Publora API key.
 */
function publoraClient(apiKey) {
  return axios.create({
    baseURL: BASE_URL,
    headers: {
      'Content-Type': 'application/json',
      'x-publora-key': apiKey,
    },
    timeout: 30000,
  });
}

/**
 * Get platform connections for a user.
 */
async function getConnections(apiKey) {
  const client = publoraClient(apiKey);
  const { data } = await client.get('/platform-connections');
  return data.connections || [];
}

/**
 * Create a draft post. Returns postGroupId.
 */
async function createPost(apiKey, { content, platforms, platformSettings }) {
  const client = publoraClient(apiKey);
  const body = { content, platforms };
  if (platformSettings) body.platformSettings = platformSettings;
  const { data } = await client.post('/create-post', body);
  if (!data.postGroupId) throw new Error('No postGroupId returned from Publora');
  return data.postGroupId;
}

/**
 * Get a pre-signed S3 upload URL for a media file.
 */
async function getUploadUrl(apiKey, { fileName, contentType, mediaType, postGroupId }) {
  const client = publoraClient(apiKey);
  const { data } = await client.post('/get-upload-url', {
    fileName,
    contentType,
    type: mediaType, // 'video' or 'image'
    postGroupId,
  });
  if (!data.uploadUrl) throw new Error('No uploadUrl returned from Publora');
  return data.uploadUrl;
}

/**
 * Upload a buffer directly to S3 using the pre-signed URL.
 */
async function uploadToS3(uploadUrl, fileBuffer, contentType) {
  await axios.put(uploadUrl, fileBuffer, {
    headers: { 'Content-Type': contentType },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    timeout: 120000,
  });
}

/**
 * Schedule (publish immediately) an existing draft post.
 */
async function publishPost(apiKey, postGroupId) {
  const client = publoraClient(apiKey);
  const scheduledTime = new Date().toISOString();
  const { data } = await client.put(`/update-post/${postGroupId}`, {
    status: 'scheduled',
    scheduledTime,
  });
  return data;
}

/**
 * Get post status.
 */
async function getPost(apiKey, postGroupId) {
  const client = publoraClient(apiKey);
  const { data } = await client.get(`/get-post/${postGroupId}`);
  return data;
}

module.exports = {
  getConnections,
  createPost,
  getUploadUrl,
  uploadToS3,
  publishPost,
  getPost,
};
