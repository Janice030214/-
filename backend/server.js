require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const sharp = require('sharp');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const FormData = require('form-data');

const app = express();
const port = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Configure multer for memory storage
const storage = multer.memoryStorage();
const upload = multer({ storage: storage, limits: { files: 5 } });

// Helper to simulate API call
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// 辅助函数：等待并轮询结果
const pollResult = async (getUrl, headers) => {
  for (let i = 0; i < 60; i++) { // 最多轮询 60 次，每次 3 秒 = 180 秒
    await delay(3000);
    console.log(`[轮询] 正在查询结果 (尝试 ${i + 1}/60)...`);
    try {
      const res = await axios.get(getUrl, { headers, timeout: 30000 });
      const data = res.data.data || res.data;
      console.log(`[轮询状态] 当前状态: ${data.status}`);
      
      if (data.status === 'failed' || data.status === 'canceled') {
        throw new Error(`任务失败，状态: ${data.status}, 错误: ${JSON.stringify(data.error) || '未知'}`);
      }

      // AtlasCloud 成功状态可能是 completed 或 succeeded
      if ((data.status === 'succeeded' || data.status === 'completed') && data.outputs) {
        // 在这里打印最原始的 outputs 结构，如果报错或没有成功解析，您可以把这行日志发给我
        console.log("【调试】任务成功！原始 outputs 数据为:", JSON.stringify(data.outputs, null, 2));

        let finalUrl = null;
        if (Array.isArray(data.outputs)) {
          const outputItem = data.outputs[0];
          if (typeof outputItem === 'string') {
            finalUrl = outputItem;
          } else if (outputItem && outputItem.data && outputItem.data[0]) {
             if (outputItem.data[0].b64_json) {
               finalUrl = `data:image/png;base64,${outputItem.data[0].b64_json}`;
             } else {
               finalUrl = outputItem.data[0].url;
             }
          } else if (outputItem && outputItem.url) {
            finalUrl = outputItem.url;
          } else if (outputItem && outputItem.image_url) { // 增加对 fal.ai 类似风格的兼容
            finalUrl = outputItem.image_url;
          }
        } else if (typeof data.outputs === 'string') {
          finalUrl = data.outputs;
        } else if (data.outputs && typeof data.outputs === 'object') {
          // 如果 outputs 直接是一个对象
          if (data.outputs.url) finalUrl = data.outputs.url;
          else if (data.outputs.image_url) finalUrl = data.outputs.image_url;
          else if (data.outputs.data && data.outputs.data[0] && data.outputs.data[0].url) finalUrl = data.outputs.data[0].url;
        }

        if (finalUrl) {
          // 解决 OSS Referer 防盗链问题：
          // 如果拿到的是一个 http/https URL，我们在后端将其下载下来，然后转成 base64 发给前端
          // 这样前端直接展示 base64 图片，就不需要向阿里云 OSS 发起请求了，也就不会触发防盗链（AccessDenied）。
          if (finalUrl.startsWith('http')) {
            console.log(`[处理防盗链] 正在从第三方 OSS 下载图片以规避 Referer 限制: ${finalUrl}`);
            try {
              const imageResponse = await axios.get(finalUrl, {
                responseType: 'arraybuffer',
                headers: {
                   // 可以尝试伪造一个空的 referer，或者干脆让后端发请求（后端通常不会默认带上浏览器的 Origin 和 Referer）
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
                }
              });
              const base64Str = Buffer.from(imageResponse.data, 'binary').toString('base64');
              const contentType = imageResponse.headers['content-type'] || 'image/png';
              return `data:${contentType};base64,${base64Str}`;
            } catch (dlErr) {
               console.error(`❌ 下载第三方图片失败: ${dlErr.message}`);
               // 如果下载失败，退而求其次返回原 URL，尽管它可能还是会被拦截
               return finalUrl;
            }
          }
          
          return finalUrl; // 本身就是 base64 的话直接返回
        }
        
        // 如果代码走到了这里，说明 API 成功了，但是上面几十行的解析逻辑全都没命中
        throw new Error("任务成功，但是未能从返回结构中找到图片链接！数据结构为: " + JSON.stringify(data.outputs));
      }
    } catch (pollErr) {
       // 捕获到 500 等异常时，如果是 axios 抛出的，打印 response data
       const errDetail = pollErr.response ? JSON.stringify(pollErr.response.data) : pollErr.message;
       console.warn(`[轮询警告] 第 ${i+1} 次查询时发生网络或解析异常:`, errDetail);
       // 连续报错太多次的话直接抛出，避免死等
       if (i > 10 && !pollErr.message.includes('timeout')) {
          throw new Error(`轮询接口持续报错: ${errDetail}`);
       }
    }
  }
  throw new Error("任务超时（已等待 3 分钟），可能任务仍在队列中。");
};

// ---------------- 新增功能：AI 智能抠图 ----------------
app.post('/api/remove-bg', upload.array('images', 5), async (req, res) => {
  try {
    const files = req.files;
    if (!files || files.length === 0) {
      return res.status(400).json({ error: '请上传至少一张商品图片进行抠图' });
    }
    if (files.length > 5) {
      return res.status(400).json({ error: '抠图最多支持5张图片' });
    }

    console.log(`[API抠图] 收到 ${files.length} 张图片，开始通过第三方 API 抠图...`);
    
    // 如果没有配置 AI_API_URL，则退回到原有的本地锐化(Sharp)模拟逻辑
    if (!process.env.AI_API_URL) {
      console.log(`[API抠图] 警告: 未配置 AI_API_URL，使用 Sharp 本地模拟添加透明通道。`);
      const mattedImages = await Promise.all(
        files.map(async (file) => {
          const processedBuffer = await sharp(file.buffer).ensureAlpha().png().toBuffer();
          return `data:image/png;base64,${processedBuffer.toString('base64')}`;
        })
      );
      return res.json({ success: true, mattedImages });
    }

    // 调用第三方 API 进行抠图
    const mattedImages = [];
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.AI_API_KEY}`
    };

    for (let i = 0; i < files.length; i++) {
      console.log(`[API抠图] 正在处理第 ${i + 1}/${files.length} 张图片`);
      const fileBuffer = files[i].buffer;
      const imageBase64Str = `data:image/jpeg;base64,${fileBuffer.toString('base64')}`;
      
      const apiPayload = {
        model: process.env.AI_REMOVE_BG_MODEL || 'briaai/rmbg-1.4', // 默认使用常见的开源抠图模型
        enable_base64_output: true,
        enable_sync_mode: false,
        image: imageBase64Str // 注意这里很多抠图模型使用的是单数 image 参数，具体可能需要参考该平台的抠图API文档
      };

      try {
        const apiResponse = await axios.post(process.env.AI_API_URL, apiPayload, {
          headers,
          timeout: 60000
        });

        if (apiResponse.data && (apiResponse.data.data.status === 'processing' || apiResponse.data.data.status === 'starting')) {
          const getUrl = apiResponse.data.data.urls.get;
          console.log(`[API抠图] 任务ID: ${apiResponse.data.data.id}，开始轮询...`);
          const finalImageUrl = await pollResult(getUrl, headers);
          mattedImages.push(finalImageUrl);
        } else {
           // 处理同步返回的情况
           console.warn("[API抠图] 接口未返回 processing，尝试直接解析");
           if(apiResponse.data.data && apiResponse.data.data.outputs) {
             let url = apiResponse.data.data.outputs[0];
             if(typeof url !== 'string' && url.url) url = url.url;
             mattedImages.push(url);
           } else {
              throw new Error("解析抠图结果失败");
           }
        }
      } catch (err) {
        console.error(`❌ [API抠图] 第 ${i + 1} 张图片抠图失败:`, err.message);
        throw err;
      }
    }

    console.log('[API抠图] 所有图片抠图完成！');
    res.json({
      success: true,
      message: "抠图成功",
      mattedImages
    });

  } catch (error) {
    console.error("抠图失败:", error);
    res.status(500).json({ error: `AI 抠图过程发生错误: ${error.message}` });
  }
});

// ---------------- 原有的海报生成接口 ----------------
app.post('/api/generate', upload.array('images', 5), async (req, res) => {
  try {
    const files = req.files;
    const { prompt: userPrompt } = req.body;

    if (!files || files.length === 0) {
      return res.status(400).json({ error: '请上传至少一张商品图片' });
    }
    if (files.length > 5) {
      return res.status(400).json({ error: '最多支持5张图片' });
    }

    console.log(`[1/4] 开始处理 ${files.length} 张图片... (模拟 AI 抠图)`);
    // 第1步：AI 智能抠图 (模拟)
    // 实际应调用 Rembg 或 SAM API
    const mattedImages = await Promise.all(
      files.map(async (file) => {
        // 模拟调用第三方抠图服务，这里只是简单读取原图并确保带 Alpha 通道
        return await sharp(file.buffer).ensureAlpha().toBuffer();
      })
    );

    console.log('[2/4] 自动排版与图层合成 (Canvas Layout)');
    // 第2步：自动排版与图层合成
    const CANVAS_SIZE = 1024;
    let baseCanvas = sharp({
      create: {
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      }
    });

    const composites = [];
    // 简单的排版规则：如果是1个居中，多个则平铺
    for (let i = 0; i < mattedImages.length; i++) {
      const imgBuffer = mattedImages[i];
      // 将图片缩放至适合尺寸
      const size = Math.floor(CANVAS_SIZE / (mattedImages.length + 1));
      const resized = await sharp(imgBuffer).resize(size, size, { fit: 'contain' }).toBuffer();
      
      let left = Math.floor((CANVAS_SIZE - size) / 2);
      let top = Math.floor((CANVAS_SIZE - size) / 2);

      if (mattedImages.length > 1) {
         left = Math.floor((CANVAS_SIZE / mattedImages.length) * i + (CANVAS_SIZE / mattedImages.length - size) / 2);
         top = Math.floor(CANVAS_SIZE / 2 - size / 2);
      }

      composites.push({
        input: resized,
        top,
        left
      });
    }

    // 生成透明底图，并确保转成带有透明通道的 PNG 格式 (降低一点点分辨率和体积，避免第三方网关 502/413)
    const CANVAS_OUTPUT_SIZE = 1024;
    const layoutImageBuffer = await baseCanvas
      .composite(composites)
      .resize(CANVAS_OUTPUT_SIZE, CANVAS_OUTPUT_SIZE)
      .jpeg({ quality: 80 }) // 尝试改用 JPEG 格式，极大减小体积，因为 Qwen 官方示例中的 URL 是 .jpg
      .toBuffer();
    
    console.log('[3/4] 生成遮罩 (Mask) 与 深度图 (Depth)');
    // 第3步：生成 Mask (提取 Alpha 通道)
    const maskBuffer = await sharp(layoutImageBuffer)
      .ensureAlpha()
      .resize(CANVAS_OUTPUT_SIZE, CANVAS_OUTPUT_SIZE)
      .jpeg({ quality: 80 })
      .toBuffer();
    
    // 模拟深度图 (实际中可调用 MiDaS 等模型生成，或指定纯色底图代表平整表面)
    const depthBuffer = await sharp({
      create: {
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        channels: 3,
        background: { r: 128, g: 128, b: 128 } // 灰色深度图示意
      }
    }).png().toBuffer();

    console.log('[4/4] Prompt 融合与 API 调用');
    // 第4步：Prompt 拼装与 API 调用
    const baseStylePrompt = "placed on a glossy reflective surface, surrounded by dynamic crystal-clear water splashes forming an elegant fluid frame, smooth gradient blue background, high-end commercial product photography, professional studio lighting, soft reflections, photorealistic, 8k resolution, highly detailed, clean and modern, luxurious aesthetic";
    const finalPrompt = `${files.length} product(s), ${userPrompt || ''}, ${baseStylePrompt}`;

    // 构造发往 OpenAI Image Edit 兼容 API 的 Payload (application/json 格式)
    // 根据 API 错误提示，AtlasCloud 平台要求 Content-Type 为 application/json 而非 multipart/form-data
    // 很多平台在 ECONNRESET 时是因为 Base64 字符串里的 `data:image/jpeg;base64,` 前缀或体积过大导致网关重置连接
    const imageBase64Str = `data:image/jpeg;base64,${layoutImageBuffer.toString('base64')}`;
    // 尝试直接传没有前缀的 base64 (部分平台比如 fal/replicate 要求带，部分如 OpenAI 要求不带。我们这里优先遵守 OpenAI 和通义的纯 base64 习惯)
    const pureBase64Str = layoutImageBuffer.toString('base64');

    const apiPayload = {
      model: process.env.AI_MODEL_NAME || 'openai/gpt-image-2/edit',
      enable_base64_output: true, // 开启 base64 输出，避免处理防盗链下载
      enable_sync_mode: false,    // 保持异步模式（我们在下面有 pollResult 轮询机制）
      images: [imageBase64Str],   // 根据官方文档，这里要求是数组形式的 images
      input_fidelity: "high",     // 保留原图细节
      output_format: "jpeg",      // 输出格式为 jpeg
      prompt: finalPrompt,
      quality: "medium",          // 默认生图质量
      size: '1024x1024'           // 恢复使用 'x' 连接尺寸
    };

    // 辅助函数：等待并轮询结果
    const pollResult = async (getUrl, headers) => {
      for (let i = 0; i < 60; i++) { // 最多轮询 60 次，每次 3 秒 = 180 秒
        await delay(3000);
        console.log(`[轮询] 正在查询生图结果 (尝试 ${i + 1}/60)...`);
        try {
          const res = await axios.get(getUrl, { headers, timeout: 30000 });
          const data = res.data.data || res.data;
          console.log(`[轮询状态] 当前状态: ${data.status}`);
          
          if (data.status === 'failed' || data.status === 'canceled') {
            throw new Error(`生成失败，状态: ${data.status}, 错误: ${JSON.stringify(data.error) || '未知'}`);
          }

          // AtlasCloud 成功状态可能是 completed 或 succeeded
          if ((data.status === 'succeeded' || data.status === 'completed') && data.outputs) {
            // 在这里打印最原始的 outputs 结构，如果报错或没有成功解析，您可以把这行日志发给我
            console.log("【调试】生图成功！原始 outputs 数据为:", JSON.stringify(data.outputs, null, 2));

            let finalUrl = null;
            if (Array.isArray(data.outputs)) {
              const outputItem = data.outputs[0];
              if (typeof outputItem === 'string') {
                finalUrl = outputItem;
              } else if (outputItem && outputItem.data && outputItem.data[0]) {
                 if (outputItem.data[0].b64_json) {
                   finalUrl = `data:image/png;base64,${outputItem.data[0].b64_json}`;
                 } else {
                   finalUrl = outputItem.data[0].url;
                 }
              } else if (outputItem && outputItem.url) {
                finalUrl = outputItem.url;
              } else if (outputItem && outputItem.image_url) { // 增加对 fal.ai 类似风格的兼容
                finalUrl = outputItem.image_url;
              }
            } else if (typeof data.outputs === 'string') {
              finalUrl = data.outputs;
            } else if (data.outputs && typeof data.outputs === 'object') {
              // 如果 outputs 直接是一个对象
              if (data.outputs.url) finalUrl = data.outputs.url;
              else if (data.outputs.image_url) finalUrl = data.outputs.image_url;
              else if (data.outputs.data && data.outputs.data[0] && data.outputs.data[0].url) finalUrl = data.outputs.data[0].url;
            }

            if (finalUrl) {
              // 解决 OSS Referer 防盗链问题：
              // 如果拿到的是一个 http/https URL，我们在后端将其下载下来，然后转成 base64 发给前端
              // 这样前端直接展示 base64 图片，就不需要向阿里云 OSS 发起请求了，也就不会触发防盗链（AccessDenied）。
              if (finalUrl.startsWith('http')) {
                console.log(`[处理防盗链] 正在从第三方 OSS 下载图片以规避 Referer 限制: ${finalUrl}`);
                try {
                  const imageResponse = await axios.get(finalUrl, {
                    responseType: 'arraybuffer',
                    headers: {
                       // 可以尝试伪造一个空的 referer，或者干脆让后端发请求（后端通常不会默认带上浏览器的 Origin 和 Referer）
                      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
                    }
                  });
                  const base64Str = Buffer.from(imageResponse.data, 'binary').toString('base64');
                  const contentType = imageResponse.headers['content-type'] || 'image/png';
                  return `data:${contentType};base64,${base64Str}`;
                } catch (dlErr) {
                   console.error(`❌ 下载第三方图片失败: ${dlErr.message}`);
                   // 如果下载失败，退而求其次返回原 URL，尽管它可能还是会被拦截
                   return finalUrl;
                }
              }
              
              return finalUrl; // 本身就是 base64 的话直接返回
            }
            
            // 如果代码走到了这里，说明 API 成功了，但是上面几十行的解析逻辑全都没命中
            throw new Error("生图成功，但是未能从返回结构中找到图片链接！数据结构为: " + JSON.stringify(data.outputs));
          }
        } catch (pollErr) {
           // 捕获到 500 等异常时，如果是 axios 抛出的，打印 response data
           const errDetail = pollErr.response ? JSON.stringify(pollErr.response.data) : pollErr.message;
           console.warn(`[轮询警告] 第 ${i+1} 次查询时发生网络或解析异常:`, errDetail);
           // 连续报错太多次的话直接抛出，避免死等
           if (i > 10 && !pollErr.message.includes('timeout')) {
              throw new Error(`轮询接口持续报错: ${errDetail}`);
           }
        }
      }
      throw new Error("生图超时（已等待 3 分钟），可能任务仍在队列中。");
    };

    let resultImageUrl = `data:image/png;base64,${layoutImageBuffer.toString('base64')}`;

    // 如果配置了真实的 AI API，就发起请求
    if (process.env.AI_API_URL) {
      console.log(`[5/5] 正在向第三方生图服务发起真实请求: ${process.env.AI_API_URL}`);
      try {
        const headers = {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.AI_API_KEY}`
        };

        const apiResponse = await axios.post(process.env.AI_API_URL, apiPayload, {
          headers,
          timeout: 120000 // 提交任务接口可能耗时较长，增加到 120 秒
        });

        // 检查是否返回了异步任务的轮询结构
        if (apiResponse.data && apiResponse.data.data && apiResponse.data.data.status === 'processing') {
          const getUrl = apiResponse.data.data.urls.get;
          console.log(`[异步任务] 已提交，任务ID: ${apiResponse.data.data.id}，开始轮询结果...`);
          
          // 轮询获取最终图片 URL
          const finalImageUrl = await pollResult(getUrl, headers);
          resultImageUrl = finalImageUrl;
          console.log('[完成] 成功获取真实 AI 生图结果');
        } else {
          // 尝试直接解析
          console.warn("API 没有返回异步 processing 状态，尝试直接解析");
          if (apiResponse.data && apiResponse.data.data && apiResponse.data.data.length > 0) {
            const resultData = apiResponse.data.data[0];
            if (resultData.b64_json) {
              resultImageUrl = `data:image/png;base64,${resultData.b64_json}`;
            } else if (resultData.url) {
              resultImageUrl = resultData.url;
            }
          } else {
             throw new Error("API 返回了无法解析的结构：" + JSON.stringify(apiResponse.data));
          }
        }
      } catch (apiError) {
        console.error("❌ 调用第三方生图 API 失败:", apiError.message);
        if (apiError.response) {
          console.error("API 响应错误详情:", JSON.stringify(apiError.response.data).substring(0, 500));
        }
        // 我们不再静默降级返回底图，而是抛出异常告诉前端失败了
        return res.status(500).json({ error: `AI 生图失败: ${apiError.message}` });
      }
    } else {
      console.log("[跳过] 尚未配置第三方 API，返回排版底图模拟成功状态。");
    }

    // 返回给前端
    res.json({
      success: true,
      message: "海报生成成功",
      imageUrl: resultImageUrl,
      debugPayload: {
        prompt: finalPrompt,
        filesCount: files.length
      }
    });

  } catch (error) {
    console.error("生成失败:", error);
    res.status(500).json({ error: '生图过程发生错误' });
  }
});

app.listen(port, () => {
  console.log(`Backend server running at http://localhost:${port}`);
});
