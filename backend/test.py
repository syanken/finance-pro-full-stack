
import requests
import time
import pandas as pd
import tushare as ts
from config import TushareConfig

# index=1
# total=1000
# all_data=pd.DataFrame()
# while index*20<total:
#     url=f"https://push2.eastmoney.com/webguest/api/qt/clist/get?timil=1&np=3&fltt=1&invt=2&fs=b%3Abk1408%2Bf%3A!50&fields=f12%2Cf13%2Cf14%2Cf1%2Cf2%2Cf4%2Cf3%2Cf152%2Cf5%2Cf6%2Cf7%2Cf15%2Cf18%2Cf16%2Cf17%2Cf10%2Cf8%2Cf9%2Cf23&fid=f3&pn={index}&pz=20&po=1&dect=1"
#     # url=f"https://push2.eastmoney.com/webguest/api/qt/clist/get?timil=1&np=1&fltt=1&invt=2&fs=m%3A90%2Bt%3A3%2Bf%3A!50&fields=f12%2Cf13%2Cf14%2Cf1%2Cf2%2Cf4%2Cf3%2Cf152%2Cf20%2Cf8%2Cf104%2Cf105%2Cf128%2Cf140%2Cf141%2Cf207%2Cf208%2Cf209%2Cf136%2Cf222&fid=f3&pn={index}&pz=20&po=1&dect=1"
#     response = requests.get(url)
#     data=response.json()['data']
    
#     if data is not None:
#         total=data['total']
#         diff=data['diff']   
#         df=pd.DataFrame(diff)
#         all_data=pd.concat([all_data,df],axis=0)
#     index+=1
#     print(data)
# print(all_data)

# pro = ts.pro_api(TushareConfig.API_TOKEN)

# today = time.strftime('%Y%m%d')
# yesterday = time.strftime('%Y%m%d', time.localtime(time.time() - 86400))
# df = pro.daily(trade_date=yesterday)
# stock_basic = pro.stock_basic(
#     exchange='',
#     list_status='L',
#     fields='ts_code,name'
# )
# print(stock_basic)


url="https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=90.BK1119&ut=fa5fd1943c7b386f172d6893dbfba10b&fields1=f1%2Cf2%2Cf3%2Cf4%2Cf5%2Cf6&fields2=f51%2Cf52%2Cf53%2Cf54%2Cf55%2Cf56%2Cf57%2Cf58%2Cf59%2Cf60%2Cf61&klt=101&fqt=1&end=20500101&lmt=120"
response = requests.get(url,headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36 Edg/148.0.0.0',
    'cookie':f"qgqp_b_id=a8b43139f5f75ec97317153e7433a55d; nid18=045433a1a98507a70ab3c1f001b0bece;"
})

data=response.json()['data']
print(len(data['klines']))