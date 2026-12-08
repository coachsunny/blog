# 一鍵從遠端伺服器 r3700 拉回最新社群分發包 (social_posts) 與佇列紀錄 (_drafts)
Write-Host "🔄 正在從 r3700 同步最新社群分發包至 D:\blog\social_posts\ ..." -ForegroundColor Cyan
scp -r r3700:/home/sunny/blog/social_posts/* D:\blog\social_posts\
Write-Host "🔄 正在同步 _drafts 狀態..." -ForegroundColor Cyan
scp r3700:/home/sunny/blog/_drafts/*.jsonl r3700:/home/sunny/blog/_drafts/*.json D:\blog\_drafts\ 2>$null
Write-Host "✅ 同步完成！請直接打開 D:\blog\social_posts\ 取用今日貼文與短影音。" -ForegroundColor Green
